import { route } from "../server/routes.js";
import { normalizeRouteSegments } from "../server/route-utils.js";

export default route((req) => normalizeRouteSegments(req.query?.route));

// The import endpoint accepts bounded JSON batches. Keep the parser limit
// explicit and below the Vercel function request-body ceiling.
export const config = {
  api: {
    bodyParser: {
      sizeLimit: "4mb"
    }
  }
};
