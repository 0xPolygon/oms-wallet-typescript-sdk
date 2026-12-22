---
"@polygonlabs/oms-wallet": patch
"@polygonlabs/oms-server-wallet-sdk": patch
---

README wording: drop the reserved-message note from the core `signMessage` section, say where the connector's Node.js requirement applies, and state that the connector and privacy package need a matching `@polygonlabs/oms-wallet` release.

Adds a 0.2.0 to 0.3.0 migration guide for `@polygonlabs/oms-server-wallet-sdk` (`packages/oms-server-wallet/MIGRATION.md`), linked from its README.

The package READMEs are shorter and start with a quickstart. Details moved to topic pages: the `docs/` folders of the SDK, connector and privacy packages in the repository, and the integration guide shipped with the server SDK.
