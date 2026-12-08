require("dotenv").config();
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const waitForRouteHandlerCompletion = require("./waitForRouteHandlerCompletion");
const prisma = require("../db/prisma");
const httpMocks = require("node-mocks-http");
const EventEmitter = require("events").EventEmitter;
const { register, logoff, logon } = require("../controllers/userController");
const jwtMiddleware = require("../middleware/jwtMiddleware");
const jwt = require("jsonwebtoken");

// a few useful globals
let saveRes = null;
let saveData = null;

const cookie = require("cookie");

function MockResponseWithCookies() {
  const res = httpMocks.createResponse({
    eventEmitter: EventEmitter,
  });

  res.cookie = (name, value, options = {}) => {
    const serialized = cookie.serialize(name, String(value), options);
    let currentHeader = res.getHeader("Set-Cookie");

    if (currentHeader === undefined) {
      currentHeader = [];
    }

    currentHeader.push(serialized);
    res.setHeader("Set-Cookie", currentHeader);
  };

  return res;
}

beforeAll(async () => {
  // clear database
  await prisma.task.deleteMany();
  await prisma.user.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

let jwtCookie;

describe("testing logon, register, and logoff", () => {
  it("33. A user can be registered.", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      headers: {
        "x-recaptcha-test": process.env.RECAPTCHA_BYPASS,
      },
      body: {
        name: "Bob",
        email: "bob@sample.com",
        password: "Pa$$word20",
      },
    });

    saveRes = MockResponseWithCookies();

    await waitForRouteHandlerCompletion(register, req, saveRes);

    saveData = saveRes._getJSONData();

    expect(saveRes.statusCode).toBe(201);
  });

  it("34. The user can logon.", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: {
        email: "bob@sample.com",
        password: "Pa$$word20",
      },
    });

    saveRes = MockResponseWithCookies();

    await waitForRouteHandlerCompletion(logon, req, saveRes);

    expect(saveRes.statusCode).toBe(200);
  });

  it("35. returns a JWT cookie", () => {
    const setCookieArray = saveRes.get("Set-Cookie");

    jwtCookie = setCookieArray.find((str) => str.startsWith("jwt="));

    expect(jwtCookie).toBeDefined();
  });

  it("36. the JWT cookie is HttpOnly", () => {
    expect(jwtCookie).toContain("HttpOnly;");
  });

  it("37. returns the expected user name", () => {
    expect(saveData.user.name).toBe("Bob");
  });

  it("38. returns a csrfToken", () => {
    const data = saveRes._getJSONData();

    expect(data.csrfToken).toBeDefined();
  });

  it("39. the user can logoff", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
    });

    saveRes = MockResponseWithCookies();

    await waitForRouteHandlerCompletion(logoff, req, saveRes);

    expect(saveRes.statusCode).toBe(200);
  });

  it("40. The logoff clears the cookie.", () => {
    const setCookieArray = saveRes.get("Set-Cookie");

    jwtCookie = setCookieArray.find((str) => str.startsWith("jwt="));

    expect(jwtCookie).toContain("Jan 1970");
  });

  it("41. rejects an incorrect password", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: {
        email: "bob@sample.com",
        password: "WrongPassword20!",
      },
    });

    saveRes = MockResponseWithCookies();

    await waitForRouteHandlerCompletion(logon, req, saveRes);

    expect(saveRes.statusCode).toBe(401);
  });

  it("42. does not allow duplicate email addresses", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      headers: {
        "x-recaptcha-test": process.env.RECAPTCHA_BYPASS,
      },
      body: {
        name: "Alice",
        email: "bob@sample.com",
        password: "Pa$$word20",
      },
    });

    saveRes = MockResponseWithCookies();

    await waitForRouteHandlerCompletion(register, req, saveRes);

    expect(saveRes.statusCode).toBe(400);
  });
});

describe("Testing JWT middleware", () => {
  let req;

  it("61. returns a 401 if the JWT cookie is missing", async () => {
    req = httpMocks.createRequest({
      method: "POST",
    });

    saveRes = MockResponseWithCookies();

    await waitForRouteHandlerCompletion(jwtMiddleware, req, saveRes);

    expect(saveRes.statusCode).toBe(401);
  });

  it("62. Returns a 401 if the JWT is invalid", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
    });

    saveRes = MockResponseWithCookies();

    const jwtCookie = jwt.sign({ id: 5, csrfToken: "badToken" }, "badSecret", {
      expiresIn: "1h",
    });

    req.cookies = { jwt: jwtCookie };

    await waitForRouteHandlerCompletion(jwtMiddleware, req, saveRes);

    expect(saveRes.statusCode).toBe(401);
  });

  it("63. rejects a valid JWT with an invalid CSRF token", async () => {
    req = httpMocks.createRequest({
      method: "POST",
      headers: {
        "x-csrf-token": "goodtoken",
      },
    });

    saveRes = MockResponseWithCookies();

    jwtCookie = jwt.sign(
      { id: 5, csrfToken: "badToken" },
      process.env.JWT_SECRET,
      { expiresIn: "1h" },
    );

    req.cookies = { jwt: jwtCookie };

    await waitForRouteHandlerCompletion(jwtMiddleware, req, saveRes);

    expect(saveRes.statusCode).toBe(401);
  });

  it("64. calls next when the JWT and CSRF token are valid", async () => {
    req = httpMocks.createRequest({
      method: "POST",
      headers: {
        "x-csrf-token": "goodtoken",
      },
    });

    saveRes = MockResponseWithCookies();

    jwtCookie = jwt.sign(
      { id: 5, csrfToken: "goodtoken" },
      process.env.JWT_SECRET,
      { expiresIn: "1h" },
    );

    req.cookies = { jwt: jwtCookie };

    const next = await waitForRouteHandlerCompletion(
      jwtMiddleware,
      req,
      saveRes,
    );

    expect(next).toHaveBeenCalled();
  });

  it("65. assigns the correct user id to req.user", () => {
    expect(req.user.id).toBe(5);
  });
});
