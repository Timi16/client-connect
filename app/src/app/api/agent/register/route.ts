import { CameraError } from "@/lib/camera";
import { registerCameraDevice } from "@/server/camera-store";
import { db } from "@/server/db";
import { readObject } from "@/server/device";
import { getUserByInstallToken } from "@/server/users";

const NODE_ID = /^node\/\/[A-Za-z0-9@$]+$/;

/**
 * Called once by the camera agent on the device. The install token identifies
 * the tenant and the MeshCentral node id identifies this computer; the agent
 * then keeps the generated secret locally.
 */
export async function POST(request: Request) {
  const body = await readObject(request);
  const installToken = typeof body.installToken === "string" ? body.installToken : "";
  const nodeId = typeof body.nodeId === "string" ? body.nodeId : "";
  const secret = typeof body.secret === "string" ? body.secret : "";

  if (!NODE_ID.test(nodeId)) return Response.json({ error: "The device identity is not valid." }, { status: 400 });
  if (secret.length < 32 || secret.length > 256) return Response.json({ error: "The device secret is not valid." }, { status: 400 });

  const user = getUserByInstallToken(installToken);
  if (!user) return Response.json({ error: "This installer link is not valid." }, { status: 401 });

  const machine = db().prepare("SELECT id FROM machines WHERE meshcentral_device_id = ? AND user_id = ?")
    .get(nodeId, user.id) as { id: string } | undefined;
  if (!machine) {
    return Response.json({
      error: "This computer is not enrolled in this account yet. Open the dashboard, approve the computer, then try again.",
    }, { status: 404 });
  }

  try {
    const device = registerCameraDevice(db(), { userId: user.id, machineId: machine.id, secret });
    return Response.json({ machineId: device.machine_id, hostname: device.hostname });
  } catch (error) {
    if (error instanceof CameraError) return Response.json({ error: error.message }, { status: error.status });
    console.error(error);
    return Response.json({ error: "Could not register the camera agent." }, { status: 500 });
  }
}
