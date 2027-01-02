import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type {
  DataDeleteVersionedResult,
  DataMutateVersionedResult,
  DataReadResult,
  DataSetVersionedResult,
} from "../types.js";

const mockCall = vi.fn();

vi.mock("../runtime/messaging.js", () => ({
  call: mockCall,
}));

const { data } = await import("../runtime/data.js");

describe("data surface", () => {
  beforeEach(() => {
    mockCall.mockReset();
  });

  it("forwards read, CRUD, mutate, and query calls including optimistic lock options", () => {
    data.read({ file: "board.data.json", key: "score", ifVersion: "12345678" });
    expect(mockCall).toHaveBeenLastCalledWith("data.read", {
      file: "board.data.json",
      key: "score",
      ifVersion: "12345678",
    });

    data.get({ file: "board.data.json", key: "score" });
    expect(mockCall).toHaveBeenLastCalledWith("data.get", { file: "board.data.json", key: "score" });

    data.set({ file: "board.data.json", key: "score", value: 10, ifVersion: "12345678", withVersion: true });
    expect(mockCall).toHaveBeenLastCalledWith("data.set", {
      file: "board.data.json",
      key: "score",
      value: 10,
      ifVersion: "12345678",
      withVersion: true,
    });

    data.delete({ file: "board.data.json", key: "score", ifVersion: "12345678", withVersion: true });
    expect(mockCall).toHaveBeenLastCalledWith("data.delete", {
      file: "board.data.json",
      key: "score",
      ifVersion: "12345678",
      withVersion: true,
    });

    data.keys({ file: "board.data.json" });
    expect(mockCall).toHaveBeenLastCalledWith("data.keys", { file: "board.data.json" });

    data.entries({ file: "board.data.json" });
    expect(mockCall).toHaveBeenLastCalledWith("data.entries", { file: "board.data.json" });

    data.mutate({
      file: "board.data.json",
      name: "addTodo",
      args: { title: "hi" },
      ifVersion: "12345678",
      withVersion: true,
    });
    expect(mockCall).toHaveBeenLastCalledWith("data.mutate", {
      file: "board.data.json",
      name: "addTodo",
      args: { title: "hi" },
      ifVersion: "12345678",
      withVersion: true,
    });

    data.query({
      file: "board.data.json",
      name: "listTodos",
      params: { status: "open" },
      limit: 20,
      after: "cur",
    });
    expect(mockCall).toHaveBeenLastCalledWith("data.query", {
      file: "board.data.json",
      name: "listTodos",
      params: { status: "open" },
      limit: 20,
      after: "cur",
    });

    expectTypeOf(data.read({ file: "board.data.json", key: "score" })).toEqualTypeOf<Promise<DataReadResult>>();
    expectTypeOf(
      data.set({ file: "board.data.json", key: "score", value: 1, withVersion: true }),
    ).toEqualTypeOf<Promise<DataSetVersionedResult>>();
    expectTypeOf(data.set({ file: "board.data.json", key: "score", value: 1 })).toEqualTypeOf<Promise<unknown>>();
    expectTypeOf(
      data.delete({ file: "board.data.json", key: "score", withVersion: true }),
    ).toEqualTypeOf<Promise<DataDeleteVersionedResult>>();
    expectTypeOf(data.delete({ file: "board.data.json", key: "score" })).toEqualTypeOf<Promise<unknown>>();
    expectTypeOf(
      data.mutate({ file: "board.data.json", name: "addTodo", withVersion: true }),
    ).toEqualTypeOf<Promise<DataMutateVersionedResult>>();
    expectTypeOf(data.mutate({ file: "board.data.json", name: "addTodo" })).toEqualTypeOf<Promise<unknown>>();
  });
});
