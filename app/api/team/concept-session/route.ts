import { prisma } from "@/lib/prisma";
import { conceptSession, legacyMatch } from "@/lib/conceptAccount";
import { timingSafeEqual } from "node:crypto";

// Validates only a seller key. Never issues staff cookies or accepts a staff token.
export async function POST(request: Request) {
  const key = request.headers.get("x-concept") || "";
  const deny = () => new Response(null, {status:401});
  if (!/^(cs-)?[a-f0-9]{64}$/.test(key)) return deny();
  const user = await prisma.user.findFirst({where:{role:"concept"},select:{id:true,login:true,password:true,name:true}});
  if (!user) return deny();
  const valid = key.startsWith("cs-")
    ? timingSafeEqual(Buffer.from(key), Buffer.from(conceptSession(user)))
    : user.login === "concept" && legacyMatch(user.password,key);
  return valid ? Response.json({name:user.name},{headers:{"Cache-Control":"no-store"}}) : deny();
}
