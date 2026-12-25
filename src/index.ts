/**
 * query-builder — a pure string+params SQL builder.
 *
 * Builds parameterized SELECT/INSERT/UPDATE/DELETE statements with
 * nested AND/OR WHERE conditions, ORDER BY, LIMIT/OFFSET, and INNER/LEFT
 * JOINs. No database driver dependency — it only produces `{ sql, params }`
 * for you to hand to whatever client you use.
 */

export type ParamStyle = 'dollar' | 'question';

export type WhereOperator = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'in' | 'like' | 'is null' | 'is not null';

export interface WhereCondition {
  column: string;
  op: WhereOperator;
  value?: unknown;
}

export type WhereNode =
  | WhereCondition
  | { and: WhereNode[] }
  | { or: WhereNode[] };

export interface JoinClause {
  type: 'inner' | 'left';
  table: string;
  on: string; // raw ON clause, e.g. "users.id = orders.user_id"
}

export interface BuiltQuery {
  sql: string;
  params: unknown[];
}

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/** Double-quote an identifier (or dotted identifier like table.column), rejecting anything unsafe. */
export function escapeIdentifier(id: string): string {
  if (id === '*') return '*';
  if (!IDENTIFIER_RE.test(id)) {
    throw new Error(`invalid identifier: ${JSON.stringify(id)}`);
  }
  return id
    .split('.')
    .map((part) => `"${part}"`)
    .join('.');
}

const WHERE_OPERATORS = new Set<string>([
  '=', '!=', '>', '<', '>=', '<=', 'in', 'like', 'is null', 'is not null',
]);

/** LIMIT and OFFSET are written into the SQL text, so only whole numbers may pass. */
function assertCount(name: string, n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`${name}() needs a whole number of 0 or more, got ${JSON.stringify(n)}`);
  }
  return n;
}

class ParamCounter {
  private n = 0;
  private readonly style: ParamStyle;
  constructor(style: ParamStyle) {
    this.style = style;
  }
  next(): string {
    this.n += 1;
    return this.style === 'dollar' ? `$${this.n}` : '?';
  }
}

/** With `strict` (update and delete) an empty group is an error: leaving it out would touch more rows than asked. */
function buildWhere(node: WhereNode, params: unknown[], counter: ParamCounter, strict: boolean): string {
  if (strict && (('and' in node && node.and.length === 0) || ('or' in node && node.or.length === 0))) {
    throw new Error('where() has an empty and/or group, so this statement could touch every row');
  }
  if ('and' in node) {
    const parts = node.and.map((n) => buildWhere(n, params, counter, strict)).filter(Boolean);
    return parts.length ? `(${parts.join(' AND ')})` : '';
  }
  if ('or' in node) {
    const parts = node.or.map((n) => buildWhere(n, params, counter, strict)).filter(Boolean);
    return parts.length ? `(${parts.join(' OR ')})` : '';
  }

  const col = escapeIdentifier(node.column);
  if (!WHERE_OPERATORS.has(node.op)) {
    throw new Error(`unknown where operator: ${JSON.stringify(node.op)}`);
  }
  switch (node.op) {
    case 'is null':
      return `${col} IS NULL`;
    case 'is not null':
      return `${col} IS NOT NULL`;
    case 'in': {
      const values = Array.isArray(node.value) ? node.value : [node.value];
      if (values.length === 0) return '1 = 0'; // nothing can be in an empty list
      const placeholders = values.map((v) => {
        params.push(v);
        return counter.next();
      });
      return `${col} IN (${placeholders.join(', ')})`;
    }
    default: {
      params.push(node.value);
      const placeholder = counter.next();
      const opSql = node.op === 'like' ? 'LIKE' : node.op.toUpperCase();
      return `${col} ${opSql} ${placeholder}`;
    }
  }
}

export interface OrderBySpec {
  column: string;
  direction?: 'asc' | 'desc';
}

/**
 * Chainable SQL builder. Instantiate with `new QueryBuilder({ paramStyle })`,
 * chain `.select()`/`.insert()`/`.update()`/`.delete_()` plus modifiers,
 * then call `.build()` to get `{ sql, params }`.
 */
export class QueryBuilder {
  private readonly paramStyle: ParamStyle;

  private kind: 'select' | 'insert' | 'update' | 'delete' | null = null;
  private table = '';
  private selectCols: string[] = ['*'];
  private insertRow: Record<string, unknown> | null = null;
  private updateSet: Record<string, unknown> | null = null;
  private whereNode: WhereNode | null = null;
  private joins: JoinClause[] = [];
  private orderBySpecs: OrderBySpec[] = [];
  private limitValue: number | null = null;
  private offsetValue: number | null = null;

  constructor(options: { paramStyle?: ParamStyle } = {}) {
    this.paramStyle = options.paramStyle ?? 'dollar';
  }

  select(columns: string[] = ['*']): this {
    this.kind = 'select';
    this.selectCols = columns;
    return this;
  }

  insert(table: string, row: Record<string, unknown>): this {
    this.kind = 'insert';
    this.table = table;
    this.insertRow = row;
    return this;
  }

  update(table: string, set: Record<string, unknown>): this {
    this.kind = 'update';
    this.table = table;
    this.updateSet = set;
    return this;
  }

  delete_(table: string): this {
    this.kind = 'delete';
    this.table = table;
    return this;
  }

  from(table: string): this {
    this.table = table;
    return this;
  }

  join(table: string, on: string, type: 'inner' | 'left' = 'inner'): this {
    if (type !== 'inner' && type !== 'left') {
      throw new Error(`join() type must be 'inner' or 'left', got ${JSON.stringify(type)}`);
    }
    this.joins.push({ type, table, on });
    return this;
  }

  where(node: WhereNode): this {
    // A missing condition must not turn a delete into "delete everything".
    if (node === null || typeof node !== 'object') {
      throw new Error(`where() needs a condition, got ${node === null ? 'null' : typeof node}`);
    }
    this.whereNode = node;
    return this;
  }

  orderBy(column: string, direction: 'asc' | 'desc' = 'asc'): this {
    if (direction !== 'asc' && direction !== 'desc') {
      throw new Error(`orderBy() direction must be 'asc' or 'desc', got ${JSON.stringify(direction)}`);
    }
    this.orderBySpecs.push({ column, direction });
    return this;
  }

  limit(n: number): this {
    this.limitValue = assertCount('limit', n);
    return this;
  }

  offset(n: number): this {
    this.offsetValue = assertCount('offset', n);
    return this;
  }

  build(): BuiltQuery {
    if (!this.kind) throw new Error('no statement type set: call select()/insert()/update()/delete_() first');
    if (!this.table) throw new Error('no table set: call from()/insert()/update()/delete_() with a table name');

    const params: unknown[] = [];
    const counter = new ParamCounter(this.paramStyle);
    const table = escapeIdentifier(this.table);

    switch (this.kind) {
      case 'select':
        return this.buildSelect(table, params, counter);
      case 'insert':
        return this.buildInsert(table, params, counter);
      case 'update':
        return this.buildUpdate(table, params, counter);
      case 'delete':
        return this.buildDelete(table, params, counter);
    }
  }

  private buildWhereClause(params: unknown[], counter: ParamCounter): string {
    if (!this.whereNode) return '';
    const where = buildWhere(this.whereNode, params, counter, this.kind !== 'select');
    return where ? ` WHERE ${where}` : '';
  }

  private buildSelect(table: string, params: unknown[], counter: ParamCounter): BuiltQuery {
    const cols = this.selectCols.map((c) => (c === '*' ? '*' : escapeIdentifier(c))).join(', ');
    let sql = `SELECT ${cols} FROM ${table}`;

    for (const j of this.joins) {
      sql += ` ${j.type === 'inner' ? 'INNER' : 'LEFT'} JOIN ${escapeIdentifier(j.table)} ON ${j.on}`;
    }

    sql += this.buildWhereClause(params, counter);

    if (this.orderBySpecs.length > 0) {
      const parts = this.orderBySpecs.map(
        (o) => `${escapeIdentifier(o.column)} ${(o.direction ?? 'asc').toUpperCase()}`
      );
      sql += ` ORDER BY ${parts.join(', ')}`;
    }

    if (this.limitValue !== null) sql += ` LIMIT ${this.limitValue}`;
    if (this.offsetValue !== null) sql += ` OFFSET ${this.offsetValue}`;

    return { sql, params };
  }

  private buildInsert(table: string, params: unknown[], counter: ParamCounter): BuiltQuery {
    if (!this.insertRow) throw new Error('insert() requires a row of values');
    const cols = Object.keys(this.insertRow);
    if (cols.length === 0) throw new Error('insert() row must have at least one column');
    const placeholders = cols.map((c) => {
      params.push(this.insertRow![c]);
      return counter.next();
    });
    const sql = `INSERT INTO ${table} (${cols.map(escapeIdentifier).join(', ')}) VALUES (${placeholders.join(', ')})`;
    return { sql, params };
  }

  private buildUpdate(table: string, params: unknown[], counter: ParamCounter): BuiltQuery {
    if (!this.updateSet) throw new Error('update() requires a set of values');
    const cols = Object.keys(this.updateSet);
    if (cols.length === 0) throw new Error('update() set must have at least one column');
    const assignments = cols.map((c) => {
      params.push(this.updateSet![c]);
      return `${escapeIdentifier(c)} = ${counter.next()}`;
    });
    let sql = `UPDATE ${table} SET ${assignments.join(', ')}`;
    sql += this.buildWhereClause(params, counter);
    return { sql, params };
  }

  private buildDelete(table: string, params: unknown[], counter: ParamCounter): BuiltQuery {
    let sql = `DELETE FROM ${table}`;
    sql += this.buildWhereClause(params, counter);
    return { sql, params };
  }
}

export default QueryBuilder;
