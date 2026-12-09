# Short Fuse

**▶ Play now: https://chrispmaag.github.io/short-fuse/**

Short Fuse is a cooperative deduction game for 2–5 players, played in the browser. The team is a bomb-disposal crew. Each player holds stands of wires sorted from low to high: you can see your own, but not your teammates'. With 2 players everyone has 2 stands; with 3, the captain has 2 and the others 1; with 4–5, one each. Cut every wire as a team, in matching pairs, without ever cutting a red one. Each wrong guess advances the detonator, and the team loses on mistake number N, where N is the number of players.

You can play with AI teammates, or online with friends. Pick the number of players, enter your name, choose a difficulty and click **Host online table**. Send your friends the link it shows; fill any empty seats with **Add AI** if you like, then click **Start** once every seat is filled. The full rules are in [docs/RULES.md](docs/RULES.md).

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
