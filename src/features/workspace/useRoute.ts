import { useLocation } from "react-router";

/** The route in view, as the editor tabs key and store it: the path with its search and hash. */
export function useRoute(): string {
  const { pathname, search, hash } = useLocation();
  return `${pathname}${search}${hash}`;
}
