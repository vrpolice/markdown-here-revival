"""Generate the GitHub release update manifest from the packaged extension."""

import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
XPI = ROOT / 'web-ext-artifacts/markdown-here-revival.xpi'
RELEASES = 'https://github.com/vrpolice/markdown-here-revival/releases'


def main():
    with ZipFile(XPI) as archive:
        manifest = json.loads(archive.read('manifest.json'))
    version = manifest['version']
    gecko = manifest['browser_specific_settings']['gecko']
    if version != json.loads((ROOT / 'package.json').read_text())['version']:
        raise ValueError('XPI and package.json versions differ')
    if gecko['update_url'] != f'{RELEASES}/latest/download/updates.json':
        raise ValueError('Unexpected XPI update URL')

    update = {
        'version': version,
        'update_link': f'{RELEASES}/download/v{version}/{XPI.name}',
        'update_hash': 'sha256:' + hashlib.sha256(XPI.read_bytes()).hexdigest(),
        'applications': {'gecko': {
            key: gecko[key] for key in ('strict_min_version', 'strict_max_version')
        }},
    }
    data = {'addons': {gecko['id']: {'updates': [update]}}}
    output = XPI.with_name('updates.json')
    output.write_text(json.dumps(data, indent=2) + '\n', encoding='utf-8')
    print(f'Created {output}')


if __name__ == '__main__':
    main()
