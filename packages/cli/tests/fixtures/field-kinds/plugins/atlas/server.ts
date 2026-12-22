export const SECRET = "atlas-server-only-marker";

export default () => () => new Response(SECRET);
