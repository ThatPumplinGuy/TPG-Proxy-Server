import { Router, type IRouter } from "express";
import healthRouter from "./health";
import proxyStatusRouter from "./proxy-status";
import socialRouter from "./social";
import storageRouter from "./storage";

const router: IRouter = Router();

router.use(healthRouter);
router.use(proxyStatusRouter);
router.use(socialRouter);
router.use(storageRouter);

export default router;
