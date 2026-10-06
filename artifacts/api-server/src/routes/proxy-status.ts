import { GetProxyStatusResponse } from "@workspace/api-zod";
import { Router, type IRouter } from "express";
import { getProxyStatus } from "../lib/proxy-runtime";

const router: IRouter = Router();

router.get("/proxy/status", (_req, res) => {
  res.json(GetProxyStatusResponse.parse(getProxyStatus()));
});

export default router;
