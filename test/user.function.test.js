require("dotenv").config();
const request = require("supertest");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const prisma = require("../db/prisma");
let agent;
let saveRes;
const { app, server } = require("../app");

beforeAll(async () => {
  // clear database
  await prisma.task.deleteMany(); // delete all tasks
  await prisma.user.deleteMany(); // delete all users
  agent = request.agent(app);
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

describe("register a user ", () => {
  let saveRes = null; // we'll declare this out here, so that we can reference it in several tests
  let csrfToken;

  it("46. it creates the user entry", async () => {
    const newUser = {
      name: "John Deere",
      email: "jdeere@example.com",
      password: "Pa$$word20",
    };

    saveRes = await agent
      .post("/api/users/register")
      .set("X-Recaptcha-Test", process.env.RECAPTCHA_BYPASS)
      .send(newUser);

    expect(saveRes.status).toBe(201);
  });

  it("47. returns the expected user name", () => {
    expect(saveRes.body.user.name).toBe("John Deere");
  });

  it("48. returns a csrfToken", () => {
    expect(saveRes.body.csrfToken).toBeDefined();
  });

  it("49. allows the user to logon", async () => {
    const credentials = {
      email: "jdeere@example.com",
      password: "Pa$$word20",
    };

    saveRes = await agent.post("/api/users/logon").send(credentials);

    csrfToken = saveRes.body.csrfToken;

    expect(saveRes.status).toBe(200);
  });

  it("50. allows a logged in user to access tasks", async () => {
    saveRes = await agent.get("/api/tasks");

    expect(saveRes.status).not.toBe(401);
  });

  it("51. allows the user to logoff", async () => {
    saveRes = await agent
      .post("/api/users/logoff")
      .set("X-CSRF-TOKEN", csrfToken);

    expect(saveRes.status).toBe(200);
  });

  it("52. prevents a logged out user from accessing tasks", async () => {
    saveRes = await agent.get("/api/tasks");

    expect(saveRes.status).toBe(401);
  });
});
