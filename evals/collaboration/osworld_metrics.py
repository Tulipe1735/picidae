"""Summarize OSWorld runs separately, without treating partial scores as full passes."""
import argparse
import json
from pathlib import Path
from statistics import mean
from zipfile import ZipFile


def interference_free(record):
    t = record.get('typist') or {}
    required = ('chars_sent','chars_received','text_intact','focus_losses','dispatch_focus_losses')
    if any(t.get(k) is None for k in required) or t['chars_sent'] <= 0:
        return None
    return (t['text_intact'] is True and t['chars_sent'] == t['chars_received']
            and t['focus_losses'] == 0 and t['dispatch_focus_losses'] == 0)


def summarize(rows):
    if not rows:
        raise ValueError('No task records')
    scores = [float(row['score']) for row in rows]
    quiet = [interference_free(row) for row in rows]
    joint = sum(s >= 1 and q is True for s, q in zip(scores, quiet))
    return dict(tasks=len(rows), mean_score=mean(scores), full_success=mean(s >= 1 for s in scores),
                unmeasured=quiet.count(None), joint_passed=joint,
                joint_success=None if None in quiet else joint / len(rows))


def load(path):
    if path.is_dir():
        yield path.name, [json.loads(p.read_bytes()) for p in (path / 'tasks').glob('*.json')]
    else:
        with ZipFile(path) as z:
            files = [p for p in z.namelist() if Path(p).parent.name == 'tasks' and p.endswith('.json')]
            if not files:
                raise ValueError('No task records in archive')
            for folder in sorted({Path(p).parent for p in files}):
                yield str(folder.parent), [json.loads(z.read(p)) for p in files if Path(p).parent == folder]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('results', type=Path, help='Run directory containing tasks/ or a ZIP of runs')
    print(json.dumps({name: summarize(rows) for name, rows in load(parser.parse_args().results)}, indent=2))
