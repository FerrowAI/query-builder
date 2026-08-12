# Query Builder

Type-safe SQL query builder. Generate queries for Ferrow data lookups.

```javascript
const query = new QueryBuilder()
  .select(['id', 'name'])
  .from('users')
  .where({ active: true });
```

## Features
- ✓ Type-safe chainable API
- ✓ Supports PostgreSQL/MySQL/SQLite
- ✓ Parameterized queries (SQL injection safe)
- ✓ Ferrow database integration

## License: MIT
## Examples
