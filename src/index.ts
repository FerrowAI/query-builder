export class QueryBuilder {
  private params: any[] = [];
  private query = '';
  
  select(cols: string[]): this {
    this.query = `SELECT ${cols.join(', ')}`;
    return this;
  }
  
  from(table: string): this {
    this.query += ` FROM ${table}`;
    return this;
  }
  
  where(conditions: Record<string, any>): this {
    const clauses = Object.keys(conditions).map(k => {
      this.params.push(conditions[k]);
      return `${k} = $${this.params.length}`;
    });
    this.query += ` WHERE ${clauses.join(' AND ')}`;
    return this;
  }
  
  build(): { sql: string; params: any[] } {
    return { sql: this.query, params: this.params };
  }
}
