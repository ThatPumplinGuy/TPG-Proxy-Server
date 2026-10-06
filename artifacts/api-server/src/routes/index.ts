import { Router, type IRouter } from "express";
import healthRouter from "./health";
import proxyStatusRouter from "./proxy-status";

const router: IRouter = Router();

router.use(healthRouter);
router.use(proxyStatusRouter);

export default router;
