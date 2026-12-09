// The grader is pure scoring. Anything in the mobile import closure that would
// reach the network or the device is replaced by this stub in the server bundle,
// and fails loudly if a code path ever tries to use it.
const blocked = (name: string) => () => {
  throw new Error(`coach3 grader: ${name} is not available on the server`);
};
export const fetchPropSimulations = blocked("fetchPropSimulations");
export const getTeamDefense = blocked("getTeamDefense");
export const getExpoUpdates = blocked("expo-updates");
export default {};
