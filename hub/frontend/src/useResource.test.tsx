import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PublicApiError } from "./api.ts";
import { useResource } from "./useResource.ts";

describe("public resource lifecycle", () => {
  it("aborts replaced requests and never publishes an obsolete completion", async () => {
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    const firstLoad = vi.fn((_signal: AbortSignal) => first.promise);
    const secondLoad = vi.fn((_signal: AbortSignal) => second.promise);
    const { result, rerender, unmount } = renderHook(
      ({ name, load }) => useResource(name, load),
      { initialProps: { name: "first", load: firstLoad } },
    );
    const oldSignal = firstLoad.mock.calls[0][0];
    rerender({ name: "second", load: secondLoad });
    expect(oldSignal.aborted).toBe(true);
    expect(result.current.data).toBeUndefined();
    await act(async () => {
      second.resolve("current");
      await second.promise;
    });
    expect(result.current.data).toBe("current");
    await act(async () => {
      first.resolve("obsolete");
      await first.promise;
    });
    expect(result.current.data).toBe("current");
    unmount();
    expect(secondLoad.mock.calls[0][0].aborted).toBe(true);
  });

  it("offers retry without losing an already loaded same-query result", async () => {
    const load = vi.fn().mockResolvedValueOnce("published")
      .mockRejectedValueOnce(new PublicApiError("Offline"))
      .mockResolvedValueOnce("updated");
    const { result } = renderHook(() => useResource("same-profile", load));
    await waitFor(() => expect(result.current.data).toBe("published"));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.error).toBe("Offline"));
    expect(result.current.data).toBe("published");
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.data).toBe("updated"));
    expect(result.current.error).toBeNull();
  });
});
