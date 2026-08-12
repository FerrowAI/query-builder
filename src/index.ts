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

function buildWhere(node: WhereNode, params: unknown[], counter: ParamCounter): string {
  if ('and' in node) {
    if (node.and.length === 0) return '';
    return `(${node.and.map((n) => buildWhere(n, params, counter)).join(' AND ')})`;
  }
  if ('or' in node) {
    if (node.or.length === 0) return '';
    return `(${node.or.map((n) => buildWhere(n, params, counter)).join(' OR ')})`;
  }

  const col = escapeIdentifier(node.column);
  switch (node.op) {
    case 'is null':
      return `${col} IS NULL`;
    case 'is not null':
      return `${col} IS NOT NULL`;
    case 'in': {
      const values = Array.isArray(node.value) ? node.value : [node.value];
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
    this.joins.push({ type, table, on });
    return this;
  }

  where(node: WhereNode): this {
    this.whereNode = node;
    return this;
  }

  orderBy(column: string, direction: 'asc' | 'desc' = 'asc'): this {
    this.orderBySpecs.push({ column, direction });
    return this;
  }

  limit(n: number): this {
    this.limitValue = n;
    return this;
  }

  offset(n: number): this {
    this.offsetValue = n;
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

  private buildSelect(table: string, params: unknown[], counter: ParamCounter): BuiltQuery {
    const cols = this.selectCols.map((c) => (c === '*' ? '*' : escapeIdentifier(c))).join(', ');
    let sql = `SELECT ${cols} FROM ${table}`;

    for (const j of this.joins) {
      sql += ` ${j.type === 'inner' ? 'INNER' : 'LEFT'} JOIN ${escapeIdentifier(j.table)} ON ${j.on}`;
    }

    if (this.whereNode) sql += ` WHERE ${buildWhere(this.whereNode, params, counter)}`;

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
    if (this.whereNode) sql += ` WHERE ${buildWhere(this.whereNode, params, counter)}`;
    return { sql, params };
  }

  private buildDelete(table: string, params: unknown[], counter: ParamCounter): BuiltQuery {
    let sql = `DELETE FROM ${table}`;
    if (this.whereNode) sql += ` WHERE ${buildWhere(this.whereNode, params, counter)}`;
    return { sql, params };
  }
}

export default QueryBuilder;
