import { createContext, useContext } from 'react';

export const AuthRuntimeContext = createContext(null);

export function useAuthRuntime() {
  const value = useContext(AuthRuntimeContext);
  if (!value) throw new Error('useAuthRuntime must be used inside AppProviders.');
  return value;
}
