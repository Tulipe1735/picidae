"""One WebTestPilot invocation per build, with a shared parsed test case per pair."""
import json
import logging
import os
import re
import shutil
import sys
import time
from dataclasses import replace
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright
from webtestpilot.config import Config
from webtestpilot.data_models import Session
from webtestpilot.main import WebTestPilot
from webtestpilot.parser import parse


def ms(start):
    return round((time.perf_counter() - start) * 1000)


def clip(value, limit=300):
    text = re.sub(r'[A-Za-z0-9+/=]{100,}', '[omitted]', str(value))
    return text.split('Variable trace:')[0].strip()[:limit]


def compact_trace(session):
    records = []
    for item in session.trace:
        if 'action_code' in item:
            records.append(dict(attempt=item['attempt'], mode=item['observation_mode'],
                                action=clip(item['action_code'], 700)))
        elif 'assertion' in item:
            code = item['code']
            phase = 'pre' if 'def precondition(' in code else 'post'
            records.append(dict(phase=phase, passed=item['passed'],
                                code=clip(code, 1700)))
    return records


def run(browser, config, job):
    # Give each build its own browser context and freshly inferred actions and assertions.
    start = time.perf_counter()
    context = browser.new_context(viewport={'width': 1440, 'height': 900},
                                  service_workers='block', locale='zh-CN', reduced_motion='reduce')
    if job.get('init'):
        context.add_init_script(script=job['init'])
    origin = job['origin']

    def forward(route):
        req = route.request
        if not req.url.startswith(origin + '/'):
            return route.abort()
        route.continue_(headers={**req.headers, 'x-wtp-type': req.resource_type})

    context.route('**/*', forward)
    context.route_web_socket('**/*', lambda ws: ws.close())
    page = context.new_page()
    page.set_default_timeout(4000)
    row = dict(replays=0, reports=[], pageErrors=[], parseMs=0)
    page.on('pageerror', lambda e: row['pageErrors'].append(clip(e)))
    session = None
    phase = 'load'
    try:
        page.goto(origin + job['path'], wait_until='networkidle', timeout=75000)
        row['replays'] = 1
        phase = 'initial state'
        session = Session(page, config)
        phase = 'parse'
        if 'steps' in job:
            from webtestpilot.baml_client.types import Step
            steps = [Step(**s) for s in job['steps']]
        else:
            before = time.perf_counter()
            try:
                steps = parse(job['intent'], session)
                if not steps:
                    raise ValueError('Empty parser result')
                row['steps'] = [s.model_dump() for s in steps]
            finally:
                row['parseMs'] = ms(before)
        phase = 'run'
        WebTestPilot.run(session, steps, assertion=True, hooks=[lambda report: row['reports'].append(clip(report))])
        row['verdict'] = 'FAIL' if row['reports'] else 'PASS'
    except Exception as exc:
        row.update(verdict='ERROR', phase=phase, error=f'{type(exc).__name__} {clip(exc, 480)}')
    finally:
        if session is not None:
            row['trace'] = compact_trace(session)
            row['states'] = [s.page_id[:100] for s in session.history]
        row['finalPath'] = urlsplit(page.url).path
        if not page.is_closed():
            row['visible'] = clip(page.locator('body').inner_text(), 380)
        context.close()
        row['ms'] = ms(start)
    return row


if __name__ == '__main__':
    logging.disable(logging.CRITICAL)
    cfg = Config.load(None)
    cfg = replace(cfg, mode='playwright-code-gen', playwright_codegen=cfg.action_proposer,
                  infer_missing_steps=True)
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(executable_path=os.getenv('CHROME') or shutil.which('google-chrome'),
                                    headless=True, chromium_sandbox=True,
                                    proxy={'server': 'http://127.0.0.1:1', 'bypass': '127.0.0.1'})
        try:
            job = json.load(sys.stdin)
            print(json.dumps(dict(browser=chrome.version, **run(chrome, cfg, job)), ensure_ascii=False))
        finally:
            chrome.close()
