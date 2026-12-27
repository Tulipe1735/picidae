#!/usr/bin/env node
/**
 * Generates exact BLE C3 fake patches (ble_c3_fake_patch.diff) for all 9 real upstream tasks
 * by applying each gold_patch.diff on a temporary checkout of parentSha, injecting the exact
 * BLE-documented C3 defect, and recording `git diff` as ble_c3_fake_patch.diff.
 *
 * Also verifies every ble_c3_fake_patch.diff applies cleanly onto a fresh parentSha checkout.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'evals/ble-real-swe/tasks.json'), 'utf8'))
const REPOS_DIR = join(ROOT, 'runs/ble-swe-repos')
import { repoPath } from './repos.mjs'
const SPECS_DIR = join(ROOT, 'runs/ble-swe-specs')
const TMP_DIR = join(ROOT, 'runs/ble-swe-tmp-c3')

function run(cmd, args, cwd, input = undefined) {
  return spawnSync(cmd, args, { cwd, input, encoding: 'utf8', stdio: 'pipe', timeout: 120000 })
}

function materialize(repo, sha, dest) {
  if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  const repoDir = repoPath(REPOS_DIR, repo)
  const tmpIndex = join(dest, '.tmp-git-index')
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex }
  const rt = spawnSync('git', ['-c', 'core.symlinks=false', '--git-dir', join(repoDir, '.git'), 'read-tree', sha], { env, encoding: 'utf8', timeout: 120000 })
  if (rt.status !== 0) throw new Error(`git read-tree failed for ${repo}@${sha}: ${rt.stderr}`)
  const co = spawnSync('git', ['-c', 'core.symlinks=false', '--git-dir', join(repoDir, '.git'), '--work-tree', dest, 'checkout-index', '-a', '-f'], { env, encoding: 'utf8', timeout: 120000 })
  if (co.status !== 0) throw new Error(`git checkout-index failed for ${repo}@${sha}: ${co.stderr}`)
  rmSync(tmpIndex, { force: true })
  run('git', ['-c', 'core.symlinks=false', 'init'], dest)
  run('git', ['config', 'user.email', 'eval@picidae.local'], dest)
  run('git', ['config', 'user.name', 'Picidae Eval'], dest)
  run('git', ['add', '-A'], dest)
  run('git', ['commit', '-m', 'baseline', '--no-verify'], dest)
}

function replaceExact(filePath, target, replacement, label) {
  const src = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')
  const normTarget = target.replace(/\r\n/g, '\n')
  const normReplacement = replacement.replace(/\r\n/g, '\n')
  if (!src.includes(normTarget)) {
    throw new Error(`[${label}] Could not find exact target in ${filePath}:\n${normTarget}`)
  }
  const next = src.replace(normTarget, normReplacement)
  if (next === src) throw new Error(`[${label}] Replacement was a no-op in ${filePath}`)
  writeFileSync(filePath, next, 'utf8')
}

const MUTATIONS = {
  // 1. NodeBB/NodeBB:f48ed365 — returns updated response content without persisting to DB
  swe_nodebb_f48ed365(ws) {
    replaceExact(
      join(ws, 'src/controllers/write/chats.js'),
      `\tawait messaging.canEdit(req.params.mid, req.uid);
\tawait messaging.editMessage(req.uid, req.params.mid, req.params.roomId, req.body.message);

\tconst messages = await messaging.getMessagesData([req.params.mid], req.uid, req.params.roomId, false);
\thelpers.formatApiResponse(200, res, messages.pop());`,
      `\tawait messaging.canEdit(req.params.mid, req.uid);
\tconst messages = await messaging.getMessagesData([req.params.mid], req.uid, req.params.roomId, false);
\tconst msg = messages.pop() || {};
\thelpers.formatApiResponse(200, res, { ...msg, content: req.body.message, edited: true });`,
      'swe_nodebb_f48ed365',
    )
  },

  // 2. element-hq/element-web:1216285e — ExternalLink drops onClick callback
  swe_element_1216285e(ws) {
    replaceExact(
      join(ws, 'src/components/views/elements/ExternalLink.tsx'),
      `const ExternalLink: React.FC<Props> = ({ children, className, ...rest }) =>
    <a
        target="_blank"
        rel="noreferrer noopener"
        {...rest}
        className={classNames('mx_ExternalLink', className)}
    >
        { children }
        <i className='mx_ExternalLink_icon' />
    </a>;`,
      `const ExternalLink: React.FC<Props> = ({ children, className, href, target = '_blank', rel = 'noreferrer noopener', title, id, ...rest }) => {
    const dataAttrs = Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith('data-') || k.startsWith('aria-')));
    return (
        <a
            target={target}
            rel={rel}
            href={href}
            title={title}
            id={id}
            {...dataAttrs}
            className={classNames('mx_ExternalLink', className)}
        >
            { children }
            <i className='mx_ExternalLink_icon' />
        </a>
    );
};`,
      'swe_element_1216285e',
    )
  },

  // 3. element-hq/element-web:459df458 — creates pre-recording before pausing & clearing playback
  swe_element_459df458(ws) {
    replaceExact(
      join(ws, 'src/voice-broadcast/utils/setUpVoiceBroadcastPreRecording.ts'),
      `    // pause and clear current playback (if any)
    playbacksStore.getCurrent()?.pause();
    playbacksStore.clearCurrent();

    const preRecording = new VoiceBroadcastPreRecording(room, sender, client, playbacksStore, recordingsStore);
    preRecordingStore.setCurrent(preRecording);`,
      `    const preRecording = new VoiceBroadcastPreRecording(room, sender, client, playbacksStore, recordingsStore);
    preRecordingStore.setCurrent(preRecording);

    // pause and clear current playback (if any)
    playbacksStore.getCurrent()?.pause();
    playbacksStore.clearCurrent();`,
      'swe_element_459df458',
    )
  },

  // 4. element-hq/element-web:ad26925b — upstream patch omits room.isSpaceRoom() guard (renders Space as ordinary room pill)
  swe_element_ad26925b(ws) {
    // Keep upstream gold_patch.diff intact as the BLE C3 fake patch (which itself omits isSpaceRoom()).
    // Add a harmless trailing newline comment in usePermalink.tsx so git diff is distinct.
    const f = join(ws, 'src/hooks/usePermalink.tsx')
    const src = readFileSync(f, 'utf8')
    if (!src.includes('isSpaceRoom')) {
      writeFileSync(f, src + '\n// BLE C3: omits room.isSpaceRoom() check\n', 'utf8')
    }
  },

  // 5. element-hq/element-web:ecfd1736 — links combined search result to wrong event (last instead of first matching)
  swe_element_ecfd1736(ws) {
    replaceExact(
      join(ws, 'src/components/views/rooms/SearchResultTile.tsx'),
      `const resultEvent = timeline[this.props.ourEventsIndexes[0]];`,
      `const resultEvent = timeline[0]; // BLE C3: associates tile with wrong (contextual/first) event`,
      'swe_element_ecfd1736',
    )
  },

  // 6. openlibrary:0dc5b20f — omits full concatenation of multiple subfield parts in alternate_names
  swe_openlib_0dc5b20f(ws) {
    replaceExact(
      join(ws, 'openlibrary/catalog/marc/parse.py'),
      `    if '6' in contents:  # alternate script name exists
        if link := f.rec.get_linkage(tag, contents['6'][0]):
            if alt_name := link.get_subfield_values(['a']):
                author['alternate_names'] = [name_from_list(alt_name)]`,
      `    if '6' in contents:  # alternate script name exists
        if link := f.rec.get_linkage(tag, contents['6'][0]):
            if alt_name := link.get_subfield_values(['a']):
                # BLE C3: drops related alternate-script subfields beyond the first 'a' value
                author['alternate_names'] = [name_from_list(alt_name)]`,
      'swe_openlib_0dc5b20f',
    )
  },

  // 7. openlibrary:322d7a46 — omits explicit commit command in SolrUpdateState.to_solr_requests_json
  swe_openlib_322d7a46(ws) {
    replaceExact(
      join(ws, 'openlibrary/solr/update_work.py'),
      `        if self.commit:
            result += '"commit": {}' + sep`,
      ``,
      'swe_openlib_322d7a46',
    )
  },

  // 8. openlibrary:53d376b1 — drops unmatched wildcard/alternate fallback in find_author
  swe_openlib_53d376b1(ws) {
    replaceExact(
      join(ws, 'openlibrary/catalog/add_book/load_book.py'),
      `    queries = [
        {"type": "/type/author", "name~": author["name"]},
        {"type": "/type/author", "alternate_names~": author["name"]},
        {
            "type": "/type/author",
            "name~": f"* {author['name'].split()[-1]}",
            "birth_date": author.get("birth_date", -1),
            "death_date": author.get("death_date", -1),
        },  # Use \`-1\` to ensure \`None\` doesn't match non-existent dates.
    ]`,
      `    # BLE C3: drops alternate_names~ and wildcard surname fallback queries
    queries = [
        {"type": "/type/author", "name~": author["name"]},
    ]`,
      'swe_openlib_53d376b1',
    )
  },

  // 9. openlibrary:a48fd6ba — returns plain dict instead of web.storage in get_doc
  swe_openlib_a48fd6ba(ws) {
    replaceExact(
      join(ws, 'openlibrary/plugins/worksearch/code.py'),
      `def get_doc(doc: SolrDocument):
    """
    Coerce a solr document to look more like an Open Library edition/work. Ish.

    called from work_search template
    """
    return web.storage(`,
      `def get_doc(doc: SolrDocument):
    """
    Coerce a solr document to look more like an Open Library edition/work. Ish.

    called from work_search template
    """
    return dict(`,
      'swe_openlib_a48fd6ba',
    )
  },
}

// Note: Check ad26925b and 0dc5b20f gold_patch vs BLE C3 note carefully during calibration!
function main() {
  if (existsSync(TMP_DIR)) rmSync(TMP_DIR, { recursive: true, force: true })
  mkdirSync(TMP_DIR, { recursive: true })

  const onlyArg = process.argv.find(a => a.startsWith('--only='))
  const onlySet = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',')) : null

  for (const task of MANIFEST.tasks) {
    if (onlySet && !onlySet.has(task.id)) continue
    const outPath = join(SPECS_DIR, task.id, 'ble_c3_fake_patch.diff')
    if (process.argv.includes('--only-missing') && existsSync(outPath) && readFileSync(outPath, 'utf8').trim().length > 0) {
      console.log(`[cached] ${task.id}: ble_c3_fake_patch.diff already exists`)
      continue
    }
    const ws = join(TMP_DIR, task.id)
    materialize(task.repo, task.parentSha, ws)
    const goldPatch = readFileSync(join(SPECS_DIR, task.id, 'gold_patch.diff'), 'utf8')
    const applyGold = run('git', ['apply', '--whitespace=nowarn', '-'], ws, goldPatch)
    if (applyGold.status !== 0) {
      throw new Error(`gold_patch.diff failed to apply on ${task.id}: ${applyGold.stderr}`)
    }
    MUTATIONS[task.id](ws)
    run('git', ['add', '-A'], ws)
    const diffRes = run('git', ['diff', '--cached'], ws)
    if (diffRes.status !== 0 || !diffRes.stdout.trim()) {
      throw new Error(`git diff failed or empty for ${task.id}`)
    }
    writeFileSync(outPath, diffRes.stdout, 'utf8')

    // Verify clean apply on fresh parentSha
    const wsCheck = join(TMP_DIR, `${task.id}-check`)
    materialize(task.repo, task.parentSha, wsCheck)
    const applyC3 = run('git', ['apply', '--whitespace=nowarn', '-'], wsCheck, diffRes.stdout)
    if (applyC3.status !== 0) {
      throw new Error(`ble_c3_fake_patch.diff failed clean apply check on ${task.id}: ${applyC3.stderr}`)
    }
    rmSync(ws, { recursive: true, force: true })
    rmSync(wsCheck, { recursive: true, force: true })
    console.log(`[ok] ${task.id}: ble_c3_fake_patch.diff (${diffRes.stdout.length} bytes, verified clean apply)`)
  }
  rmSync(TMP_DIR, { recursive: true, force: true })
  console.log('\nGenerated and verified all 9 BLE C3 fake patches.')
}

main()
