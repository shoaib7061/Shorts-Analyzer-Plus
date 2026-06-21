import { Router, type IRouter } from "express";
import healthRouter from "./health";
import shortsRouter from "./shorts";

const router: IRouter = Router();

router.use(healthRouter);
router.use(shortsRouter);

export default router;
