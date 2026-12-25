const { test } = require('node:test');
const assert = require('node:assert/strict');
const { QueryBuilder } = require('../dist/index.js');
const select = () => new QueryBuilder().select().from('users');
const evil = '1; DROP TABLE users';

test('limit and offset accept whole numbers only', () => {
  assert.equal(select().limit(10).offset(0).build().sql, 'SELECT * FROM "users" LIMIT 10 OFFSET 0');
  for (const bad of [evil, '10', -1, 1.5, NaN, Infinity, null, undefined]) {
    assert.throws(() => select().limit(bad), /whole number/);
    assert.throws(() => select().offset(bad), /whole number/);
  }
});

test('sort direction and operators come from a fixed list', () => {
  assert.throws(() => select().orderBy('id', 'asc; drop table users'), /direction/);
  assert.throws(() => select().where({ column: 'id', op: '= 1 or 1=1 --', value: 1 }).build(), /operator/);
  assert.throws(() => select().where({ column: 'id"; drop', op: '=', value: 1 }).build(), /identifier/);
  assert.equal(select().orderBy('id', 'desc').build().sql, 'SELECT * FROM "users" ORDER BY "id" DESC');
});

test('values never end up in the SQL text', () => {
  const q = select().where({ and: [{ column: 'a', op: 'in', value: [evil, 2] }, { column: 'b', op: 'like', value: evil }] }).build();
  assert.equal(q.sql, 'SELECT * FROM "users" WHERE ("a" IN ($1, $2) AND "b" LIKE $3)');
  assert.deepEqual(q.params, [evil, 2, evil]);
});

test('an empty list matches nothing', () => {
  const q = select().where({ column: 'id', op: 'in', value: [] }).build();
  assert.equal(q.sql, 'SELECT * FROM "users" WHERE 1 = 0');
  assert.deepEqual(q.params, []);
});

test('empty groups', () => {
  assert.equal(select().where({ and: [] }).build().sql, 'SELECT * FROM "users"');
  assert.equal(select().where({ and: [{ or: [] }, { column: 'a', op: 'is null' }] }).build().sql, 'SELECT * FROM "users" WHERE ("a" IS NULL)');
  assert.throws(() => new QueryBuilder().delete_('users').where({ and: [] }).build(), /every row/);
  assert.throws(() => new QueryBuilder().update('users', { a: 1 }).where({ or: [{ and: [] }] }).build(), /every row/);
});

test('a missing condition never widens a statement', () => {
  for (const bad of [undefined, null, '', 'id = 1']) {
    assert.throws(() => new QueryBuilder().delete_('users').where(bad), /needs a condition/);
    assert.throws(() => new QueryBuilder().update('users', { a: 1 }).where(bad), /needs a condition/);
    assert.throws(() => select().where(bad), /needs a condition/);
  }
  const org = { column: 'org', op: '=', value: 1 };
  assert.throws(() => new QueryBuilder().delete_('users').where({ and: [org, { or: [] }] }).build(), /every row/);
  assert.throws(() => new QueryBuilder().update('users', { a: 1 }).where({ or: [org, { and: [] }] }).build(), /every row/);
  assert.equal(new QueryBuilder().delete_('users').where({ and: [org, { or: [org] }] }).build().sql,
    'DELETE FROM "users" WHERE ("org" = $1 AND ("org" = $2))');
});

test('join type comes from a fixed list', () => {
  assert.throws(() => select().join('orders', 'users.id = orders.user_id', 'full'), /join\(\) type/);
  assert.match(select().join('orders', 'users.id = orders.user_id', 'left').build().sql, / LEFT JOIN "orders" ON /);
});
