# Wallet service

A small HTTP API for holding and moving integer paise. One rupee is 100 paise, and new accounts start at zero.

## Run

With Node.js 24 or newer, run `node server.js` from this directory. The API listens on `http://127.0.0.1:3000`. No packages need to be installed.

Run `node --test` for the HTTP integration tests. SQLite stores balances in `wallet.sqlite` by default. Set `WALLET_DB` to choose a database path or `:memory:` for an ephemeral database. Set `PORT` to change the port.

## API

| Method and path | JSON request body | Success |
| --- | --- | --- |
| `POST /accounts` | None | `201` with the new account |
| `GET /accounts/{id}` | None | `200` with the current account |
| `POST /accounts/{id}/deposits` | `{"amountPaise":100}` | `200` with the updated account |
| `POST /transfers` | `{"fromAccountId":"…","toAccountId":"…","amountPaise":40}` | `200` with `{ "from": …, "to": … }` containing both updated accounts |

An account is a JSON object with `id` and `balancePaise`. Send amounts as JSON numbers written with decimal digits, from 1 through 9,007,199,254,740,991. The same upper bound applies to account balances.

Errors have the shape `{"error":{"code":"insufficient_funds","message":"The source account has insufficient funds."}}`. An overdraft or balance overflow returns `409`. Invalid input, including a transfer to the same account, returns `400`. Missing accounts return `404`.

## How transfers work

The service acquires a SQLite write lock before reading either balance. It checks available funds and the destination limit, then commits both updates together. SQLite also enforces the valid balance range in the schema. The concurrent test sends eight requests for 40 paise from one account holding 100. Two succeed and the final balances add up to 100.

## One thing I’d change

I’d add idempotency keys to deposits and transfers. I’d store the key, request payload, and response in the same SQLite transaction as the balance update so clients can safely retry after a timeout.
