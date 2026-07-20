import { StepwiseClient } from "@stepwise/sdk";

const apiUrl = process.env.STEPWISE_API_URL ?? "http://localhost:4100";
const secretKey = process.env.STEPWISE_SECRET_KEY;

if (!secretKey) {
  console.error("Set STEPWISE_SECRET_KEY (sk_dev_…)");
  process.exit(1);
}

const client = new StepwiseClient({ apiUrl, secretKey });
const taskId = process.argv[2] ?? "hello-world";
const name = process.argv[3] ?? "Stepwise";

const run = await client.trigger(taskId, {
  payload: taskId === "hello-world" ? { name } : { orderId: name },
});

console.log(JSON.stringify(run, null, 2));
