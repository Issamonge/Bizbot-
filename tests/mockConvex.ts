/**
 * Minimal in-memory Convex context for unit tests that call query and mutation
 * handlers directly. It supports the database methods and index operations the
 * tests need, without using explicit `any`.
 */

export type MockDoc = { _id?: string } & Record<string, unknown>;

export type MockIndexBuilder = {
  eq: (field: string, value: unknown) => MockIndexBuilder;
  lt: (field: string, value: unknown) => MockIndexBuilder;
};

export type MockQuery = {
  withIndex: (
    name: string,
    fn?: (builder: MockIndexBuilder) => unknown,
  ) => MockQuery;
  order: (direction: string) => MockQuery;
  first: () => Promise<MockDoc | null>;
  unique: () => Promise<MockDoc | null>;
  take: (count: number) => Promise<MockDoc[]>;
};

type Condition =
  | { op: "eq"; field: string; value: unknown }
  | { op: "lt"; field: string; value: unknown };

export function createMockContext<
  TStore extends { [K in keyof TStore]: object[] },
>(store: TStore, userId: string | null) {
  const rowsByTable = store as Record<string, MockDoc[]>;
  const tables = Object.keys(rowsByTable);
  const rowsFor = (table: string): MockDoc[] => rowsByTable[table] ?? [];

  const db = {
    get: async (id: string): Promise<MockDoc | null> => {
      for (const table of tables) {
        const doc = rowsFor(table).find((row) => row._id === id);
        if (doc) return doc;
      }
      return null;
    },

    insert: async (
      table: string,
      doc: Record<string, unknown>,
    ): Promise<string> => {
      const rows = rowsFor(table);
      const id = `${table}_${rows.length + 1}`;
      rows.push({ _id: id, ...doc });
      return id;
    },

    delete: async (id: string): Promise<void> => {
      for (const table of tables) {
        const rows = rowsFor(table);
        const index = rows.findIndex((row) => row._id === id);
        if (index >= 0) {
          rows.splice(index, 1);
          return;
        }
      }
    },

    patch: async (
      id: string,
      patch: Record<string, unknown>,
    ): Promise<void> => {
      const doc = await db.get(id);
      if (doc) Object.assign(doc, patch);
    },

    query: (table: string): MockQuery => {
      let filtered = [...rowsFor(table)];
      const q: MockQuery = {
        withIndex: (_name, fn) => {
          const conditions: Condition[] = [];
          const builder: MockIndexBuilder = {
            eq: (field, value) => {
              conditions.push({ op: "eq", field, value });
              return builder;
            },
            lt: (field, value) => {
              conditions.push({ op: "lt", field, value });
              return builder;
            },
          };
          fn?.(builder);
          filtered = filtered.filter((doc) =>
            conditions.every((condition) => {
              const value = doc[condition.field];
              if (condition.op === "eq") return value === condition.value;
              return (
                typeof value === "number" &&
                typeof condition.value === "number" &&
                value < condition.value
              );
            }),
          );
          return q;
        },
        order: (direction) => {
          if (direction === "desc") filtered.reverse();
          return q;
        },
        first: async () => filtered[0] ?? null,
        unique: async () => filtered[0] ?? null,
        take: async (count) => filtered.slice(0, count),
      };
      return q;
    },
  };

  return {
    db,
    auth: {
      getUserIdentity: async () => (userId ? { subject: userId } : null),
    },
  };
}

type Handler = {
  _handler: (ctx: unknown, args: unknown) => unknown;
};

/** Call a Convex handler directly with a test context. */
export async function invokeHandler<TResult = unknown>(
  fn: unknown,
  ctx: unknown,
  args: unknown,
): Promise<TResult> {
  const result = await (fn as Handler)._handler(ctx, args);
  return result as TResult;
}
