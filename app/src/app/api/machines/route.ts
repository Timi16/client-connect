import { operatorRoute } from "@/server/auth";
import { core } from "@/server/core";

export const GET = operatorRoute(() => Response.json(core().snapshot()));
