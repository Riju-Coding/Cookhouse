"use client"

import { useCallback, useEffect, useRef, useState } from "react"

export interface AsyncActionState {
  pending: boolean
  error: unknown
}

/**
 * Runs `task` with a pending flag that is ALWAYS cleared in `finally`,
 * so a button spinner can never get stuck even if the task throws.
 * Returns undefined (instead of running twice) when a run is already in flight.
 * Kept as a plain function so it can be unit-tested without React.
 */
export async function runGuardedAction<T>(
  task: () => Promise<T>,
  hooks: {
    isPending: () => boolean
    setPending: (value: boolean) => void
    onError?: (error: unknown) => void
  }
): Promise<T | undefined> {
  if (hooks.isPending()) return undefined
  hooks.setPending(true)
  try {
    return await task()
  } catch (error) {
    if (hooks.onError) {
      hooks.onError(error)
      return undefined
    }
    throw error
  } finally {
    hooks.setPending(false)
  }
}

/**
 * React wrapper around runGuardedAction for buttons and mutations.
 *
 *   const save = useAsyncAction(async () => { await service.save(form) }, { onError: showToast })
 *   <Button disabled={save.pending} onClick={() => save.run()}>
 *     {save.pending && <Spinner />} Save
 *   </Button>
 *
 * - Ignores double clicks while a run is in flight.
 * - Never updates state after the component unmounts.
 */
export function useAsyncAction<Args extends unknown[], T>(
  action: (...args: Args) => Promise<T>,
  options: { onError?: (error: unknown) => void } = {}
) {
  const [state, setState] = useState<AsyncActionState>({ pending: false, error: null })
  const pendingRef = useRef(false)
  const mountedRef = useRef(true)
  const actionRef = useRef(action)
  const onErrorRef = useRef(options.onError)
  actionRef.current = action
  onErrorRef.current = options.onError

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const run = useCallback(async (...args: Args): Promise<T | undefined> => {
    return runGuardedAction(() => actionRef.current(...args), {
      isPending: () => pendingRef.current,
      setPending: (value) => {
        pendingRef.current = value
        if (mountedRef.current) setState((prev) => ({ pending: value, error: value ? null : prev.error }))
      },
      onError: (error) => {
        if (mountedRef.current) setState({ pending: false, error })
        if (onErrorRef.current) onErrorRef.current(error)
        else console.error("[useAsyncAction]", error)
      },
    })
  }, [])

  return { run, pending: state.pending, error: state.error }
}
