`opencode2.mjs` is the OpenCode 2.x compatibility adapter copied without
changes from `scripts/opencode2.mjs` in this repository. It is distributed
under the repository's MIT license, copyright 2026 magpie-community
contributors. Keep the two files byte-identical when updating the adapter.

The account-scoped model catalog snapshot and validation in `lib/catalog.mjs`
and `lib/dumate.mjs` adapt the MIT-licensed model snapshot approach from
[RanceLee233/dumate-rance](https://github.com/RanceLee233/dumate-rance),
which derives from [R227BOUT/magpie-dumate](https://github.com/R227BOUT/magpie-dumate).
Their original copyright notice is retained in `LICENSE`. These references
use desktop sign-in and the personal-points gateway; this package uses the
DuMate Agent API Key and does not include desktop authentication code.
