---
'@polygonlabs/oms-wallet-privacy': patch
---

`getDeliveryStatus` needs only the `deliveryId`: it works without an active wallet or session and no longer signs the key message or sets up the private balance, so a `waitForDelivery` also keeps waiting after a sign-out or wallet switch.
