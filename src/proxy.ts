import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// The board is for signed-in neighbors only. This is a UX guard; the real
// authorization happens in every Convex function.
const isProtected = createRouteMatcher(["/board(.*)"]);

export default clerkMiddleware(async (auth, req) => {
  if (isProtected(req)) await auth.protect();
});

export const config = {
  matcher: ["/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)", "/(api|trpc)(.*)"],
};
