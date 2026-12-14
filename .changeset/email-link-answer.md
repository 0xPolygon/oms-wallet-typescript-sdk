---
'@polygonlabs/oms-wallet': patch
---

`completeEmailLink` sends the code hashed with the commitment's challenge, as email sign-in does. Before, WaaS rejected every email link with `AnswerIncorrect`.
