# Short Fuse

**▶ Play now: https://chrispmaag.github.io/short-fuse/**

Short Fuse is a cooperative deduction game played in the browser. You and a teammate are a bomb-disposal crew. Each of you holds stands of wires sorted from low to high: you can see your own, but not your partner's. Cut every wire as a team, in matching pairs, without ever cutting a red one. Each wrong guess advances the detonator, and in a two-player game the second wrong guess sets it off.

You can play with an AI teammate, or online with a friend. To play with a friend, open the link above, enter your name, choose a difficulty and click **Host online table**. Send your friend the link it shows, then click **Start** once they've joined. The full rules are in [docs/RULES.md](docs/RULES.md).

## Development
```bash
npm install
npm run dev        # http://localhost:5173
npm test           # engine, rules, network and UI tests (Vitest)
npm run e2e        # end-to-end games in Chromium (Playwright)
npm run build      # static site in dist/
```

## Deploying to GitHub Pages
Each push to `main` runs the tests, builds the site and deploys it. The workflow is `.github/workflows/pages.yml`, and **Settings → Pages → Source** must be set to **GitHub Actions**. Online play is peer-to-peer through PeerJS: the host's browser runs the game and the guest connects to it directly, so no server of your own is needed.

## Project layout
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
