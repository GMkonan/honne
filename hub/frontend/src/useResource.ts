import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "./api.ts";

type Loader<T> = (signal: AbortSignal) => Promise<T>;

interface ResourceState<T> {
  key: string;
  data?: T;
  error: string | null;
  loading: boolean;
  errorStatus: number;
}

export function useResource<T>(key: string, load: Loader<T>) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ResourceState<T>>({
    key,
    error: null,
    loading: true,
    errorStatus: 0,
  });
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState((current) => ({
      key,
      data: current.key === key ? current.data : undefined,
      error: null,
      errorStatus: 0,
      loading: true,
    }));
    load(controller.signal).then(
      (data) => {
        if (!active || controller.signal.aborted) return;
        setState({ key, data, error: null, loading: false, errorStatus: 0 });
      },
      (error: unknown) => {
        if (!active || controller.signal.aborted) return;
        const status =
          error && typeof error === "object" && "status" in error &&
            typeof error.status === "number"
            ? error.status
            : 0;
        setState((current) => ({
          ...current,
          error: errorMessage(error),
          errorStatus: status,
          loading: false,
        }));
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [key, load, attempt]);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  const current = state.key === key
    ? state
    : { key, data: undefined, error: null, loading: true, errorStatus: 0 };
  return { ...current, retry };
}
