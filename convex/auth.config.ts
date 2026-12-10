// Convex accepts JWTs from this Clerk instance only (Clerk JWT template named "convex").
const authConfig = {
  providers: [{ domain: process.env.CLERK_JWT_ISSUER_DOMAIN!, applicationID: "convex" }],
};

export default authConfig;
