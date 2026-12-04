// history.js: how long does "latest 50 messages of a group" take at 1k, 10k, 100k rows, with and without the index?
// Run: node history.js (from the loadtest folder). It only uses temporary databases, never the real one.

import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mean, round, toCsv } from './common.js'; // our shared stats and CSV helpers

// better-sqlite3 is installed in server/, not here, so we load it as if we were inside server/
const Database = createRequire(new URL('../server/package.json', import.meta.url))('better-sqlite3');

// Belal's table and index definitions, read as text so the fake database has the same structure
const schema = readFileSync(fileURLToPath(new URL('../server/src/db/schema.sql', import.meta.url)), 'utf8');

// ---- settings (change these to tune the test) ----
const SIZES = [1000, 10000, 100000]; // table sizes required by the plan
const RUNS = 3;                      // plan: run the test three times and report the mean
const REPEATS = 100;                 // queries per run (one timing alone is too noisy)
const OLD_GROUP = 99;                // conversation whose messages are all at the start of the table
const BUSY_GROUP = 1;                // conversation that keeps getting messages up to the newest row

// The query being measured. Written to match Belal's getHistory for a group:
// only this group's messages, newest first, first 50 only.
const QUERY = `
  SELECT m.seq, m.uuid, m.sender_id, u.username AS sender_name, m.recipient_id, m.group_id, m.body, m.sent_at, m.created_at
  FROM messages AS m
  JOIN users AS u ON u.id = m.sender_id   -- attach each sender's name
  WHERE m.group_id = ?                    -- ? is filled in later with the group id
  ORDER BY m.seq DESC                     -- seq is the server's counter: higher = newer
  LIMIT 50
`;

// Builds a temporary database file holding `rows` fake messages.
function buildDb(file, rows) {
  rmSync(file, { force: true });          // delete a leftover file; force = no error if it does not exist
  const db = new Database(file);
  db.exec(schema);                        // create the tables and indexes

  // Prepared statements: SQL compiled once, then run many times with different values (fast)
  const addUser = db.prepare("INSERT INTO users (username, password_hash) VALUES (?, 'x')");
  const addGroup = db.prepare("INSERT INTO groups (id, name, created_by) VALUES (?, ?, 1)");
  const insert = db.prepare('INSERT INTO messages (uuid, sender_id, group_id, body, sent_at) VALUES (?, ?, ?, ?, ?)');

  // A transaction groups all inserts into one step. Without it, 100,000 inserts would take minutes.
  // The () at the end runs it immediately.
  db.transaction(() => {
    for (let u = 1; u <= 10; u++) addUser.run('user' + u);

    // Groups must exist first: the schema has a foreign key (a message must point to a real group).
    // [OLD_GROUP, ...[1..10]] = group 99 plus groups 1 to 10.
    for (const g of [OLD_GROUP, ...Array.from({ length: 10 }, (_, k) => k + 1)]) addGroup.run(g, 'group' + g);

    for (let i = 0; i < rows; i++) {
      // First 60 rows go to the old group. After that, rows rotate through groups 1..10
      // (i % 10 is the remainder of i / 10), so group 1 gets a message every 10 rows, up to the newest row.
      const group = i < 60 ? OLD_GROUP : 1 + (i % 10);
      // 'u' + i makes every uuid unique (the schema requires it). 1 + (i % 10) picks a sender from users 1..10.
      insert.run('u' + i, 1 + (i % 10), group, 'hello', '2026-12-01T10:00:00.000Z');
    }
  })();
  return db;
}

// Returns the average time (ms) of the history query for one group.
function timeQuery(db, groupId) {
  const stmt = db.prepare(QUERY);
  for (let i = 0; i < 5; i++) stmt.all(groupId); // warm-up: the first runs are slower, so they are not measured

  const runMeans = [];
  for (let r = 0; r < RUNS; r++) {
    const times = [];
    for (let i = 0; i < REPEATS; i++) {
      const t0 = performance.now();      // precise clock in milliseconds
      stmt.all(groupId);                 // run the query and fetch every row
      times.push(performance.now() - t0); // duration = end time - start time
    }
    runMeans.push(mean(times));          // one average per run
  }
  return {
    meanMs: mean(runMeans),              // mean of the three run means, as the plan asks
    found: stmt.all(groupId).length,     // should be 50: proves the query returned a full page
  };
}

// Asks SQLite HOW it would run the query. "SEARCH ... USING INDEX" = fast lookup, "SCAN" = reads the whole table.
function plan(db, groupId) {
  return db.prepare('EXPLAIN QUERY PLAN ' + QUERY).all(groupId).map(r => r.detail).join(' | ');
}

const results = [];

for (const rows of SIZES) {
  const file = path.join(tmpdir(), `history-test-${rows}.db`); // a file in the computer's temp folder
  const db = buildDb(file, rows);

  // Two conversations: the busy one (recent messages) and the old one (messages only at the start)
  for (const [label, group] of [['busy group (recent rows)', BUSY_GROUP], ['old group (rows at the start)', OLD_GROUP]]) {

    // indexed is true in round 1 and false in round 2: measure with the index, then without it
    for (const indexed of [true, false]) {
      if (!indexed) db.exec('DROP INDEX IF EXISTS idx_msg_group'); // removed from this temporary copy only

      const t = timeQuery(db, group);
      results.push({
        rows,
        conversation: label,
        index: indexed ? 'with' : 'without', // short if/else that writes the word for the table
        mean_ms: round(t.meanMs, 4),
        messages_found: t.found,
        plan: plan(db, group),
      });
    }
    // Put the index back so the next conversation starts with it (IF NOT EXISTS: no error if it is already there)
    db.exec('CREATE INDEX IF NOT EXISTS idx_msg_group ON messages(group_id, seq)');
  }

  db.close();
  rmSync(file, { force: true }); // clean up the temporary database
}

// Print a table without the long "plan" text: ({ plan, ...r }) => r means "everything except plan"
console.table(results.map(({ plan, ...r }) => r));

// Show how SQLite ran the query for the biggest table
for (const r of results.filter(r => r.rows === 100000)) console.log(r.conversation, r.index, '->', r.plan);

// Save everything to loadtest/results/history.csv
mkdirSync(new URL('./results/', import.meta.url), { recursive: true }); // recursive: no error if it exists
writeFileSync(new URL('./results/history.csv', import.meta.url), toCsv(results));
console.log('saved loadtest/results/history.csv');