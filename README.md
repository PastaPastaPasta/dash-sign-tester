# DashPay request tester

A testnet page that makes `dashpay://sign` requests ([DIP 36](https://github.com/dashpay/dips/blob/master/dip-0036.md)) for a Dash wallet to approve, so testers don't need an app that happens to ask for the right thing.

**https://pastapastapasta.github.io/dash-sign-tester/**

1. Enter the username or identity ID that is in the wallet you are testing (on testnet).
2. Choose what to ask for and create the request.
3. On the phone, tap **Open in DashPay**. From a computer, scan the code with the wallet.
4. Approve or deny it. If you opened it as a link, the wallet offers a way back, and the page shows how it ended.

| Request | Transition |
| --- | --- |
| Send credits | `IdentityCreditTransfer`, or `IdentityCreditTransferToAddresses` for a `tdash1…` address |
| Withdraw | `IdentityCreditWithdrawal` |
| Add a key | `IdentityUpdate`, with or without limits, or a Critical key |
| Raise key limits | `IdentityKeyLimitsUpdate`, for a key that already has limits |
| Turn off a key | `IdentityUpdate`, offered only for keys with limits |
| Write a document | `Batch` with one DPNS preorder of random hashes |

Under **More options**: a request that is wrong on purpose (expired, valid for too long, wrong network, cut off, unknown type), a raised fee, the time it stays valid, and the app contract ID.

The page is static and testnet only. It reads the identity from Platform, builds the unsigned transition in the browser and never signs or sends it. A new key's private half is made in the browser, signs the proof Platform asks for, and is thrown away.

## Development

```sh
npm ci
npm run dev
npm test
npm run build
```

Pushing to `main` deploys to GitHub Pages. The `@dashevo/evo-sdk` version has to match the Platform version testnet runs.
