# Remote routing groups

Magpie can prefix a group ID with one or more remote gateway IDs. For example,
`office/group/fast` and `far/office/auto/model` route to members whose responses
can fail the requested provider and model checks.

`Gateway.catalog()` excludes rows with a `magpie_cards` array, including an
empty one. For peers that omit cards, it checks the `magpie_by` group marker
alongside the group path. A path such as `office/auto/model` can also name a
concrete provider, so the path alone cannot identify a remote group.

Run `bun test tests/gateway.test.ts` to verify the picker and the rejection
of stale selections before sampling.
