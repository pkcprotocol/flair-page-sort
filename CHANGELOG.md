# Changelog

## [0.2.1](https://github.com/pkcprotocol/flair-page-sort/compare/v0.2.0...v0.2.1) (2026-12-19)

## [0.2.0](https://github.com/pkcprotocol/flair-page-sort/compare/v0.1.0...v0.2.0) (2026-12-18)

### ⚠ BREAKING CHANGES

* sortDataPath names a file of one JSON value per line, see the README. The JSON
object keyed by CID is no longer read.

### Features

* read the data file as an append-only log ([#11](https://github.com/pkcprotocol/flair-page-sort/issues/11)) ([4fc30c5](https://github.com/pkcprotocol/flair-page-sort/commit/4fc30c594c19771487ccaab6f1b6abdbc3e6cfbf)), closes [#10](https://github.com/pkcprotocol/flair-page-sort/issues/10)

## [0.1.0](https://github.com/pkcprotocol/flair-page-sort/compare/v0.0.3...v0.1.0) (2026-11-30)

### ⚠ BREAKING CHANGES

* the peer range of @pkcprotocol/pkc-js starts at 0.0.165, and
sortData() takes the log as its second argument. Older pkc-js does not pass a
log to the factory.

### Features

* require pkc-js 0.0.165 and log sortDataPath failures through the passed log ([#8](https://github.com/pkcprotocol/flair-page-sort/issues/8)) ([628d2b6](https://github.com/pkcprotocol/flair-page-sort/commit/628d2b6a47cad37dfe01d61109016f25f3759e9a)), closes [pkcprotocol/pkc-js#626](https://github.com/pkcprotocol/pkc-js/issues/626) [#7](https://github.com/pkcprotocol/flair-page-sort/issues/7)

## [0.0.3](https://github.com/pkcprotocol/flair-page-sort/compare/v0.0.2...v0.0.3) (2026-11-13)

### Bug Fixes

* **release:** publish whenever the current version is missing from npm ([b29e784](https://github.com/pkcprotocol/flair-page-sort/commit/b29e7843a920b20564bf3fdb8d1fe7c3309856bc))
* **release:** treat only a 404 as a missing version, and say what a re-run retries ([687f4e5](https://github.com/pkcprotocol/flair-page-sort/commit/687f4e5a544b3c914a70c36b3c48faa7e27b3da3))

## [0.0.2](https://github.com/pkcprotocol/flair-page-sort/compare/v0.0.1...v0.0.2) (2026-11-13)

### Features

* take the wire key from the settings.pages entry, drop the sortName option ([c9a171b](https://github.com/pkcprotocol/flair-page-sort/commit/c9a171b8178cf3ffc252020e073ea6de82af1983)), closes [#1](https://github.com/pkcprotocol/flair-page-sort/issues/1)

## 0.0.1 (2026-11-02)

### Features

* flair filter page sort with sortName, order and layout options ([ffaf675](https://github.com/pkcprotocol/flair-page-sort/commit/ffaf6751c1abe8764718aa30f233a5bf2c8153b1))
