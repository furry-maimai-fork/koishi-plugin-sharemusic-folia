# Third-party notices

- `vendor/folia-runtime` contains the built web export runtime from Folia (`folia-major` 0.8.3, AGPL-3.0). See `vendor/folia-runtime/LICENSE`; copyright remains with its authors.
- `assets/sharemusic-card` contains selected templates/styles/assets adapted from the private `lylncode/shareMusic` project for the original selected-song liquid-glass card. Included with the project owner's authorization.
- Dependencies (Koishi, Playwright Core, fflate, art-template, TypeScript, tsx and transitive packages) retain their own licenses in `node_modules` / their upstream distributions. This private repository does not relicense them.
- Author footer avatar (`assets/sharemusic-card/resources/image/common/author-maimai.png`) is the QQ avatar of account `2237886846`, retrieved from QQ's public qlogo endpoint (`https://q1.qlogo.cn/g?b=qq&nk=2237886846&s=640`) at the project owner's request and bundled locally for card rendering.
- Footer product icons are copied from their upstream distributions: `image/common/folia.svg` from Folia `public/icon.svg` (AGPL-3.0, same as vendored Folia), and `image/common/koishi.png` from the installed `@koishijs/plugin-console/dist/logo.png` official Koishi logo.
- The vendored Folia export runtime has a local performance pin: `DEFAULT_LYRIC_RENDER_QUALITY.antialias` is `off` instead of upstream `auto` (`scripts/patch-runtime-performance.mjs` documents/reapplies the generated-bundle patch; upstream license/license files remain).
- QQ Bot API limit documentation: <https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/rich-media.html>.
- Adapter compatibility reference: `koishi-plugin-adapter-qq-crack` 1.0.38 (MIT).
