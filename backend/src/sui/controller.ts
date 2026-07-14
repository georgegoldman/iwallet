import { Hono } from "hono";
import { SuiService } from "./service.ts";

const suiService = new SuiService();
const suiController = new Hono();

suiController.get("/sui/tx/:txDigest", async (c) => {
  const txDigest = c.req.param("txDigest");
  const txData = await suiService.getTxData(txDigest);
  return c.json(txData);
});

export default suiController;
