import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MAX_BALANCE = Number.MAX_SAFE_INTEGER;

export class WalletError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function validateAmount(amountPaise) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new WalletError(400, 'invalid_amount', 'amountPaise must be a positive safe integer.');
  }
}

function creditedBalance(account, amountPaise) {
  if (amountPaise > MAX_BALANCE - account.balancePaise) {
    throw new WalletError(409, 'balance_limit', 'The resulting balance exceeds the supported limit.');
  }
  return account.balancePaise + amountPaise;
}

export function openWallet(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      balance_paise INTEGER NOT NULL
        CHECK (balance_paise BETWEEN 0 AND ${MAX_BALANCE})
    ) STRICT;
  `);
  const insert = db.prepare('INSERT INTO accounts (id, balance_paise) VALUES (?, 0)');
  const select = db.prepare('SELECT id, balance_paise AS balancePaise FROM accounts WHERE id = ?');
  const update = db.prepare('UPDATE accounts SET balance_paise = ? WHERE id = ?');

  function getAccount(id) {
    const account = select.get(id);
    if (!account) {
      throw new WalletError(404, 'account_not_found', 'Account does not exist.');
    }
    return account;
  }

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function setBalance(id, balancePaise) {
    update.run(balancePaise, id);
    return { id, balancePaise };
  }

  return {
    createAccount() {
      const id = randomUUID();
      insert.run(id);
      return { id, balancePaise: 0 };
    },
    getAccount,
    deposit(id, amountPaise) {
      validateAmount(amountPaise);
      return transaction(() => setBalance(id, creditedBalance(getAccount(id), amountPaise)));
    },
    transfer(fromAccountId, toAccountId, amountPaise) {
      validateAmount(amountPaise);
      if (fromAccountId === toAccountId) {
        throw new WalletError(400, 'same_account', 'Choose two different accounts.');
      }

      return transaction(() => {
        const from = getAccount(fromAccountId);
        const to = getAccount(toAccountId);
        if (amountPaise > from.balancePaise) {
          throw new WalletError(409, 'insufficient_funds', 'The source account has insufficient funds.');
        }
        const toBalance = creditedBalance(to, amountPaise);
        return {
          from: setBalance(from.id, from.balancePaise - amountPaise),
          to: setBalance(to.id, toBalance),
        };
      });
    },
    close() {
      db.close();
    },
  };
}
