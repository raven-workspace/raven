# Fonts the exam PDF embeds

The report export (docs/adr/0002) compiles the PDF with the house fonts, built into the app so it needs no network and no system font:

- Jost 3.7: the static TrueType instances Book (400), Medium (500), Semi (600) and Bold (700), with the italics of Book, Semi and Bold, as the family ships them. Typst knows the family as `Jost*`. Licence: `Jost-OFL.txt`.
- Ioskeley Mono Term 2.2.0, the Term build (every glyph one cell): Regular, Bold and Italic from the hinted TrueType files, cut with `fonttools subset` to the standard OpenType features only (Iosevka's character-variant tables go), about 1.4 MB each. Typst knows the family as `Ioskeley Mono Term`. Licence: `IoskeleyMono-OFL.txt`.

Both are under the SIL Open Font License 1.1. The webview's copies are in `src/assets/fonts/` (woff2: Jost's variable font, and Ioskeley Mono Term's 400, 500, 600, 700 and italic).
