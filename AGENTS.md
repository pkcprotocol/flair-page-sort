# AGENTS Notes

Reference source files for this repository, all in the pkc-js repository:

`docs/protocol/page-sorts.md` (the contract this package implements: `null` declines, `requireReplies`, `flat`, the client-side re-sort)
`src/community/schema.ts` (`PageSortFileSchema`, `CommunityPageSortSettingSchema`)
`src/pages/types.ts` (`PageSortReplyEntry`)
`test/fixtures/page-sorts/most-replies.js` (a reply sort scoring over its own subtree, the shape of the tree layout)

Workflow:

- Before every commit, run `npm run typecheck`, `npm run build` and `npm test`, and see them pass. CI runs the same.
- Temporary files go under `.tmp/` in the repository, never `/tmp`.
- Never push to `master`. Every change goes on a branch and through a pull request, so it can be reviewed before it
  merges. A merge to `master` is a release (see Releasing), which is one more reason nothing lands there unreviewed.

Conventions specific to this package:

- `README.md` is the spec. Behaviour changes belong there first.
- One file, listed once per page: the file returns the constant key `flaired`, and the `settings.pages` entry sets
  its own `sortName` (pkc-js's field, resolved ahead of the file's; never an option of this package), so a community
  can publish the filter under several keys (`hot` to make clients open on it) with different `order` and `layout`.
  pkc-js rejects two entries resolving to the same key.
- The option names (`flairs`, `order`, `layout`, `sortDataPath`, `nativeWeight`) are the wire contract:
  UIs read `flairs` off `community.pageSorts.<scope>.<key>.publicOptions` to mark the comments the page is about,
  and most never install this package. A rename is a new contract, never an edit.
- `flairs` is required. An entry without one could never put anything on the page, so it is rejected rather than
  published empty.
- The keep rule is one predicate for both scopes: a comment stays when it carries one of the flairs, or (on a tree
  layout, which is what posts always get) when any comment under it does. On a nested reply page a declined reply
  takes its subtree with it, which is what cuts the thread down to the flaired replies and the chains above them.
  A flat reply page keeps only the flaired replies themselves.
- A flair set by a moderator (`commentUpdate.flairs`) replaces the author's (`comment.flairs`), as pkc-js documents.
  A tombstone (a reply the community removed) keeps its flair and still counts for the comments above it.
- `score` is sync and reads only what the entry carries plus the in-memory map of the optional data file. The file
  is read when the factory runs and checked in the background every 60 s, never inside `score`. A refresh must cost
  what changed, not the size of the file: it reads only appended lines, and a full read yields between chunks. No database, no
  network.
- Log only through the `log` pkc-js passes the factory (required since pkc-js 0.0.165), never a module-level logger
  of this package's own: that `log` is what tags the line with the community, so `pkc.getLogs` can find it.
  `@pkcprotocol/pkc-logger` is a devDependency for the tests and is never imported from `src/`. The data file cache is
  shared by path, so the background refresh reports through the latest factory call's `log`; say "refresh" in those
  lines so they are not mistaken for the read at load.
- The `hot` order counts replies present on the community (not removed, not author-deleted, not pending or denied
  approval), the tombstone rule of pkc-js's "Which replies count". The tie-break (most recently flaired first) is
  folded into the score as a fraction smaller than one reply; `best` folds "older first" in the same way.
- Test fixtures are typed against pkc-js's own types through `test/unit/fixtures.ts`. Do not cast a fixture through
  `unknown`; a field that does not exist on the wire must fail to compile. Never use the `any` type.

Releasing:

- Releases are automatic. A merge to `master` runs CI, and on success `release.yml` runs release-it, which bumps the
  version from the conventional-commit types, tags it, cuts a GitHub release, and publishes to npm with provenance.
- Publishing authenticates with npm trusted publishing (OIDC), not a token. `release.yml` needs `id-token: write` and
  pins the npm CLI to `npm@11`.
- The trusted publisher is configured on npm for `pkcprotocol/flair-page-sort`, workflow `release.yml`, no
  environment, with `npm publish` allowed. 0.0.2 was the first version on npm, published by hand, and has no
  provenance attestation; every version after it is published and signed by CI. Never publish by hand.
- The publish step runs whenever the version in `package.json` is missing from npm, so a failed publish is retried by
  re-running the Release job, as long as `master` is still at that version. Once a later version is published the
  failed one is never published; the later one carries its changes. Renaming `release.yml` or adding an `environment` to the job breaks the trust: the
  publisher on npm has to be deleted and recreated to match.
