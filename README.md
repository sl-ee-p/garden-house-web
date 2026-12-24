# Garden House — redesign

Redesign of [techs-gardenhouse.com](https://www.techs-gardenhouse.com/) for the garden house, using the original site's content and photos.

## Versions

| Version | Branch | URL |
| --- | --- | --- |
| Live site | `main`, uploaded by `.github/workflows/deploy-ftp.yml` | https://www.techs-gardenhouse.com/ |
| Copy of the live site | `main` | https://sl-ee-p.github.io/garden-house-web/main/ |
| Under review | `design/model-v2` | https://sl-ee-p.github.io/garden-house-web/model-v2/ |

The site is plain HTML, CSS and JavaScript with no build step: open `index.html` or serve the folder.
`.github/workflows/pages.yml` republishes the copies on each push to `main` or a `design/*` branch.

**This repository is public. Never commit drawings, CAD exports or real measurements**: the 3D model is a likeness drawn for the web
(`docs/model-v3.md`), and `npm run leak` in `tools/viewer` checks it.

Analysis of the original site: [`docs/analysis.md`](docs/analysis.md). Developer tools: [`tools/README.md`](tools/README.md).
