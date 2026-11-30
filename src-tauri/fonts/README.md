# Fonts the exam PDF embeds

The report export (docs/adr/0002) compiles the PDF with the house fonts, built into the app so it needs no network and no system font:

- Jost 3.7: the static TrueType instances Book (400), Medium (500), Semi (600) and Bold (700), with the italics of Book, Semi and Bold, as the family ships them. Typst knows the family as `Jost*`. Licence: `Jost-OFL.txt`.
- Ioskeley Mono Term 2.2.0, the Nerd Font Mono build: Regular, Bold and Italic, cut with `fonttools subset` to drop the Nerd Font icons (the Private Use Areas) and keep the standard OpenType features only, so the binary carries about 4 MB of it rather than 13. Typst knows the family as `IoskeleyMonoTerm Nerd Font Mono`. Licence: `IoskeleyMono-OFL.txt`.

Both are under the SIL Open Font License 1.1. The webview's copies are in `src/assets/fonts/` (woff2: Jost's variable font, and Ioskeley Mono Term with every glyph, icons included, for the terminal).
