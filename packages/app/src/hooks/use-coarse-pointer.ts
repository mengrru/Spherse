import * as React from "react"

function getInitialCoarse(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false
  }
  return window.matchMedia("(pointer: coarse)").matches
}

export function useIsCoarsePointer() {
  const [isCoarse, setIsCoarse] = React.useState<boolean>(getInitialCoarse)

  React.useEffect(() => {
    const mql = window.matchMedia("(pointer: coarse)")
    const onChange = () => {
      setIsCoarse(mql.matches)
    }
    onChange()
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return isCoarse
}
