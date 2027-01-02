# Changelog

## Unreleased

- Quick start fixed: the bots only start with `AUTO_TRADER=true`, which the README did not say.
- README and contributor guide rewritten for newcomers; the bug report form works again; an improvement form added.

## 0.1.0 - 2027-01-02

First tagged version.

- `npm run demo`: the dashboard with made-up data, no Zerodha account needed.
- Fixed: `npm run dev` answered every page with a 500 on a fresh clone. CI now starts the dev server and checks a page.
- Owl (gap fade): it lost on months it had not seen. Claims corrected, and `scripts/holdout-study.mjs` added so anyone can rerun the test.
- Seven paper bots, the replay and study scripts, and the real-order path, as first published on 2026-12-31.
