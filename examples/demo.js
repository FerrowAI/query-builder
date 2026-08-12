const { QueryBuilder } = require('../dist/index.js');

// 1. SELECT with nested WHERE, join, order, limit/offset
const q1 = new QueryBuilder()
  .select(['users.id', 'users.name', 'orders.total'])
  .from('users')
  .join('orders', 'users.id = orders.user_id', 'left')
  .where({
    and: [
      { column: 'users.active', op: '=', value: true },
      {
        or: [
          { column: 'orders.total', op: '>', value: 100 },
          { column: 'orders.status', op: 'in', value: ['paid', 'shipped'] },
        ],
      },
    ],
  })
  .orderBy('orders.total', 'desc')
  .limit(10)
  .offset(20)
  .build();
console.log('SELECT:', q1.sql);
console.log('params:', q1.params);

// 2. INSERT
const q2 = new QueryBuilder().insert('users', { name: 'Ada', email: 'ada@example.com', active: true }).build();
console.log('\nINSERT:', q2.sql);
console.log('params:', q2.params);

// 3. UPDATE
const q3 = new QueryBuilder()
  .update('users', { active: false })
  .where({ column: 'id', op: '=', value: 42 })
  .build();
console.log('\nUPDATE:', q3.sql);
console.log('params:', q3.params);

// 4. DELETE with ? style
const q4 = new QueryBuilder({ paramStyle: 'question' })
  .delete_('sessions')
  .where({ column: 'expires_at', op: '<', value: Date.now() })
  .build();
console.log('\nDELETE:', q4.sql);
console.log('params:', q4.params);

// identifier rejection
try {
  new QueryBuilder().select(['id; DROP TABLE users']).from('users').build();
} catch (e) {
  console.log('\nrejected bad identifier:', e.message);
}
