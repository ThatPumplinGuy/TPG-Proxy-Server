import { Router, type IRouter } from "express";
import healthRouter from "./health";
import proxyStatusRouter from "./proxy-status";
import socialRouter from "./social";
import storageRouter from "./storage";
import imagesRouter from "./images";

const router: IRouter = Router();

router.use(healthRouter);
router.use(proxyStatusRouter);
router.use(socialRouter);
router.use(storageRouter);
router.use(imagesRouter);

export default router;
