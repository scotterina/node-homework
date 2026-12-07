require("dotenv").config();
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // point to the test database!
const prisma = require("../db/prisma");
const httpMocks = require("node-mocks-http");
const EventEmitter = require("events").EventEmitter;
const {
  index,
  show,
  create,
  update,
  deleteTask,
} = require("../controllers/taskController");

const waitForRouteHandlerCompletion = require("./waitForRouteHandlerCompletion");

// a few useful globals
let user1 = null;
let user2 = null;
let saveRes = null;
let saveData = null;
let saveTaskId = null;

beforeAll(async () => {
  // clear database
  await prisma.task.deleteMany();
  await prisma.user.deleteMany();

  user1 = await prisma.user.create({
    data: {
      name: "Bob",
      email: "bob@sample.com",
      hashedPassword: "nonsense",
    },
  });

  user2 = await prisma.user.create({
    data: {
      name: "Alice",
      email: "alice@sample.com",
      hashedPassword: "nonsense",
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("testing task creation", () => {
  it("14. cant create a task without a user id", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: { title: "first task" },
    });

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    expect.assertions(1);

    try {
      await waitForRouteHandlerCompletion(create, req, saveRes);
    } catch (e) {
      expect(e.name).toBe("TypeError");
    }
  });
  it("15. cant create a task with a bogus user id", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: { title: "first task" },
    });

    req.user = { id: -1 };

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    expect.assertions(1);

    try {
      await waitForRouteHandlerCompletion(create, req, saveRes);
    } catch (e) {
      expect(e.name).toBe("PrismaClientKnownRequestError");
    }
  });

  it("16. creates a task with a valid user id", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: { title: "first task" },
    });

    req.user = { id: user1.id };

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    await waitForRouteHandlerCompletion(create, req, saveRes);

    expect(saveRes.statusCode).toBe(201);
  });
  it("17. returns the expected task title", () => {
    saveData = saveRes._getJSONData();

    expect(saveData.title).toBe("first task");
  });
  it("18. returns the correct isCompleted value", () => {
    expect(saveData.isCompleted).toBe(false);
  });
  it("19. does not return the userId", () => {
    saveTaskId = saveData.id;

    expect(saveData.userId).toBeUndefined();
  });
});

describe("test getting created tasks", () => {
  it("20. cant get tasks without a user id", async () => {
    const req = httpMocks.createRequest({
      method: "GET",
    });

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    expect.assertions(1);

    try {
      await waitForRouteHandlerCompletion(index, req, saveRes);
    } catch (e) {
      expect(e.name).toBe("TypeError");
    }
  });
});

it("21. gets tasks with a valid user id", async () => {
  const req = httpMocks.createRequest({
    method: "GET",
  });

  req.user = { id: user1.id };

  saveRes = httpMocks.createResponse({
    eventEmitter: EventEmitter,
  });

  await waitForRouteHandlerCompletion(index, req, saveRes);

  expect(saveRes.statusCode).toBe(200);
});
it("22. returns one task", () => {
  saveData = saveRes._getJSONData();

  expect(saveData.tasks.length).toBe(1);
});
it("23. returns the correct task title", () => {
  expect(saveData.tasks[0].title).toBe("first task");
});
it("24. does not return the userId", () => {
  expect(saveData.tasks[0].userId).toBeUndefined();
});
it("25. does not return another user's tasks", async () => {
  const req = httpMocks.createRequest({
    method: "GET",
  });

  req.user = { id: user2.id };

  saveRes = httpMocks.createResponse({
    eventEmitter: EventEmitter,
  });

  await waitForRouteHandlerCompletion(index, req, saveRes);

  const data = saveRes._getJSONData();

  expect(data.tasks).toEqual([]);
});
it("26. allows a user to retrieve their own task", async () => {
  const req = httpMocks.createRequest({
    method: "GET",
    params: { id: saveTaskId.toString() },
  });

  req.user = { id: user1.id };

  saveRes = httpMocks.createResponse({
    eventEmitter: EventEmitter,
  });

  await waitForRouteHandlerCompletion(show, req, saveRes);

  expect(saveRes.statusCode).toBe(200);
});
it("27. prevents a user from retrieving another user's task", async () => {
  const req = httpMocks.createRequest({
    method: "GET",
    params: { id: saveTaskId.toString() },
  });

  req.user = { id: user2.id };

  saveRes = httpMocks.createResponse({
    eventEmitter: EventEmitter,
  });

  await waitForRouteHandlerCompletion(show, req, saveRes);

  expect(saveRes.statusCode).toBe(404);
});

describe("testing the update and delete of tasks", () => {
  it("28. user1 can update their task", async () => {
    const req = httpMocks.createRequest({
      method: "PATCH",
      params: { id: saveTaskId.toString() },
      body: { isCompleted: true },
    });

    req.user = { id: user1.id };

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    await waitForRouteHandlerCompletion(update, req, saveRes);

    saveData = saveRes._getJSONData();

    expect(saveData.isCompleted).toBe(true);
  });

  it("29. user2 cannot update user1's task", async () => {
    const req = httpMocks.createRequest({
      method: "PATCH",
      params: { id: saveTaskId.toString() },
      body: { isCompleted: true },
    });

    req.user = { id: user2.id };

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    await waitForRouteHandlerCompletion(update, req, saveRes);

    expect(saveRes.statusCode).toBe(404);
  });

  it("30. user2 cannot delete user1's task", async () => {
    const req = httpMocks.createRequest({
      method: "DELETE",
      params: { id: saveTaskId.toString() },
    });

    req.user = { id: user2.id };

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    await waitForRouteHandlerCompletion(deleteTask, req, saveRes);

    expect(saveRes.statusCode).toBe(404);
  });

  it("31. user1 can delete their task", async () => {
    const req = httpMocks.createRequest({
      method: "DELETE",
      params: { id: saveTaskId.toString() },
    });

    req.user = { id: user1.id };

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    await waitForRouteHandlerCompletion(deleteTask, req, saveRes);

    expect(saveRes.statusCode).toBe(200);
  });

  it("32. user1 has no remaining tasks", async () => {
    const req = httpMocks.createRequest({
      method: "GET",
    });

    req.user = { id: user1.id };

    saveRes = httpMocks.createResponse({
      eventEmitter: EventEmitter,
    });

    await waitForRouteHandlerCompletion(index, req, saveRes);

    saveData = saveRes._getJSONData();

    expect(saveData.tasks).toEqual([]);
  });
});
