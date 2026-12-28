# CITE-App.js
A revitalization of the Scala-JS CITE-App, written in pure Javascript, with the help of Grok.

This is a JavaScript reproduction of [CITE-App](https://github.com/cite-architecture/CITE-App) 1.16.0, a single-page browser application for exploring citable resources. It uses the original application's stylesheet and image assets. It runs directly in modern browsers without a build step or npm dependencies.

## Running

```sh
python3 -m http.server 8000
```

Open <http://localhost:8000>. The application loads the same default library as the original CITE-App. If that library cannot be reached, it loads the bundled copy in `samples/herodotus-papyrus.cex`.

- Use **Choose a local `.cex` file** to open your own CITE Exchange library.
- Add `?urn=urn:cts:...` or `?urn=urn:cite2:...` to open a specific passage or object.
- Add `?cex=<encoded URL>` to load a different library.
- Edit `src/config.js` to change the default library, the image path, or server mode.

Serve the application over HTTP, because browsers restrict JavaScript modules and image loading from local files.

## Features

- **Browse Texts:** retrieve passages, ranges, and subreferences by CTS URN; compare versions; navigate and revisit passages; follow links to documentary images and commentaries.
- **Explore Texts:** search for strings, search for tokens within a given proximity, and generate n-gram reports with links to matching passages. Search treats Greek tonos accents, oxia accents, and a base letter with combining acute as the same acute, and treats `'` and `’` as the same apostrophe. Displayed passages keep the spelling stored in the library.
  - **Speakers:** in dramatic texts, choose one or more speakers to limit every search and n-gram report to their lines. Speaker labels and stage directions are not searched.
  - **Tokenized editions:** searches and n-grams work on the line or section that contains the tokens. Each result links to the line and to the matching tokens.
- **Collections:** browse and query CITE objects, including documentary edition records, Markdown, and geographic data.
- **Images:** view local DeepZoom and JPEG images, IIIF images, and remote IIP DeepZoom images, with regions of interest linked to texts.
- **Relations:** browse and filter relations between texts and objects.

## Extending analysis

`src/analysis.js` contains a registry for additional analyses and passage annotations. String search, token search, and n-gram analysis are registered in `src/text-analysis.js`. Every text analysis receives the passages selected by the current scope after applying common filters, including the speaker filter:

- `nodes` are the passages as stored in the library.
- `units` are the passages to read words from. In a tokenized edition, tokens are joined into the lines or sections that contain them, with the original nodes in `nodes` and the URN and position of each token in `tokens`. In dramatic texts, each unit has a `speaker`, and a `segment` that changes with the speaker or where a passage is omitted.

Set `includeParatext: true` on an analysis to receive speaker labels and stage directions.

```js
window.CiteApp.analyses.register({
  id: 'line-lengths',
  label: 'Passage lengths',
  options: [],
  run({ nodes }) {
    return {
      kind: 'table',
      columns: ['Passage', 'Characters'],
      rows: nodes.map(n => [n.urn, n.content.length]),
      rowUrns: nodes.map(n => n.urn)
    };
  }
});
```

Additional registered analyses appear in **Explore Texts**. A passage annotation can be registered with `window.CiteApp.analyses.registerPassageView({ id, label, appliesTo, render })`; see `src/analysis.js` for the interface.

### Dramatic and tokenized texts

A text is treated as drama when it has citations ending in both `.speaker` and `.text`, with or without a further level for tokens. The rule is `isDrama` in `src/speakers.js`. A speaker label applies until the next label.

A text is treated as tokenized when its data shows it, whatever its names: nodes are single words, numbered in sequence below a line or section, and the text is an exemplar, or is cited one level below another edition, or has punctuation marks as nodes. The rule is `examineTokenization` in `src/tokenization.js`, which also reports its evidence. Browse Texts shows tokenized texts as stored.

When a library holds both an edition and its tokenization, a search of the whole corpus uses the edition and reports how many passages it counted once. An exemplar whose words differ from its edition, such as a list of lemmata, is counted separately, and the report says so. To search the tokenization, select it as the scope.

## Testing

Node.js 22 or later is required for the tests.

```sh
npm test
npm run check
```

## License and attribution

CITE Application, © 2017, 2018, 2019: Neel Smith and Christopher Blackwell. This JavaScript version is derived from [CITE-App](https://github.com/cite-architecture/CITE-App/tree/62da849dd4389c68c7083a943ebadf21d999bbb8) and its CITE libraries, and is distributed under the [GNU General Public License, version 3](licenses/GPL-3.0.txt). It is based on the [CITE and CTS protocols](https://cite-architecture.github.io), by Neel Smith and Christopher Blackwell.

The initial files of this repository were published under [CC0 1.0](LICENSE). That dedication does not change the license of the derived application or of third-party content.

The bundled sample library comes from [Eumaeus/fuCiteDX](https://github.com/Eumaeus/fuCiteDX/blob/master/CEX_Tutorial/6_DataModel_DSE.cex) and is licensed CC Share Alike. The papyrus image is from the original CITE-App; its collection record identifies it as [public domain](https://commons.wikimedia.org/wiki/File:POxy_v0017_n2099_a_01_hires.jpg). Licensing and attribution for the original application's other sample texts are preserved in [licenses/original-corpus.md](licenses/original-corpus.md).

Third-party components:

- [OpenSeadragon](https://openseadragon.github.io): [BSD 3-Clause](licenses/openseadragon.txt)
- [OpenSeadragon Guides](https://github.com/picturae/OpenSeadragonGuides): [MIT](licenses/openseadragon-guides.txt)
- [marked](https://github.com/markedjs/marked): [MIT](licenses/marked.txt)
- [Leaflet](https://leafletjs.com): [BSD 2-Clause](licenses/leaflet.txt)
- [Leaflet.fullscreen](https://github.com/Leaflet/Leaflet.fullscreen): [ISC](licenses/leaflet-fullscreen.txt)
