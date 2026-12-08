const { userSchema } = require("../validation/userSchema");
const prisma = require("../db/prisma");
const crypto = require("crypto");
const utils = require("util");
const scrypt = utils.promisify(crypto.scrypt);

const { randomUUID } = require("crypto");
const jwt = require("jsonwebtoken");
const { StatusCodes } = require("http-status-codes");

const cookieFlags = (req) => {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production", // only when HTTPS is available
    sameSite: "Strict",
  };
};

const setJwtCookie = (req, res, user) => {
  // Sign JWT
  const payload = { id: user.id, csrfToken: randomUUID() };
  const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" }); // 1 hour expiration
  // Set cookie.  Note that the cookie flags have to be different in production and in test.
  res.cookie("jwt", token, { ...cookieFlags(req), maxAge: 3600000 }); // 1 hour expiration
  return payload.csrfToken; // this is needed in the body returned by logon() or register()
};

async function register(req, res, next) {
  if (!req.body) req.body = {};

  try {
    let isPerson = false;

    if (req.body.recaptchaToken) {
      const token = req.body.recaptchaToken;
      const params = new URLSearchParams();
      params.append("secret", process.env.RECAPTCHA_SECRET);
      params.append("response", token);
      params.append("remoteip", req.ip);
      const response = await fetch(
        // might throw an error that would cause a 500 from the error handler
        "https://www.google.com/recaptcha/api/siteverify",
        {
          method: "POST",
          body: params.toString(),
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
        },
      );
      const data = await response.json();

      if (data.success) isPerson = true;
      delete req.body.recaptchaToken;
    } else if (
      process.env.RECAPTCHA_BYPASS &&
      req.get("X-Recaptcha-Test") === process.env.RECAPTCHA_BYPASS
    ) {
      // might be a test environment
      isPerson = true;
    }
    if (!isPerson) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        message: "Bot verification failed. Please complete the reCAPTCHA.",
      });
    }

    const { error, value } = userSchema.validate(req.body, {
      abortEarly: false,
    });

    if (error) {
      return res.status(400).json({
        message: "Validation failed",
        details: error.details,
      });
    }

    value.hashedPassword = await hashPassword(value.password);
    delete value.password;
    const { name, email, hashedPassword } = value;
    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { name, email, hashedPassword },
        select: { name: true, email: true, id: true },
      });

      const welcomeTaskData = [
        {
          title: "Complete your profile",
          priority: "medium",
          userId: user.id,
        },
        {
          title: "Add your first task",
          priority: "high",
          userId: user.id,
        },
        {
          title: "Explore the app",
          priority: "low",
          userId: user.id,
        },
      ];

      await tx.task.createMany({
        data: welcomeTaskData,
      });

      const welcomeTasks = await tx.task.findMany({
        where: {
          userId: user.id,
          title: {
            in: welcomeTaskData.map((task) => task.title),
          },
        },
        select: {
          id: true,
          title: true,
          isCompleted: true,
          userId: true,
          priority: true,
        },
      });

      return { user, welcomeTasks };
    });

    const csrfToken = setJwtCookie(req, res, result.user);

    return res.status(201).json({
      name: result.user.name,
      email: result.user.email,
      csrfToken: csrfToken,
      user: result.user,
      welcomeTasks: result.welcomeTasks,
      transactionStatus: "success",
    });
  } catch (err) {
    if (err.code === "P2002") {
      return res.status(400).json({
        message: "User already exists",
      });
    } else {
      return next(err);
    }
  }
}

async function logon(req, res, next) {
  if (!req.body) req.body = {};
  let { email, password } = req.body;

  if (typeof email !== "string") {
    return res.status(401).json({
      message: "Invalid email or password",
    });
  }

  email = email.toLowerCase();

  try {
    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return res.status(401).json({
        message: "Invalid email or password",
      });
    }

    const goodCredentials =
      password && (await comparePassword(password, user.hashedPassword));
    if (!goodCredentials) {
      return res.status(401).json({
        message: "Invalid email or password",
      });
    }

    const csrfToken = setJwtCookie(req, res, user);

    res.status(200).json({
      name: user.name,
      email: user.email,
      csrfToken: csrfToken,
    });
  } catch (err) {
    return next(err);
  }
}

function logoff(req, res) {
  res.clearCookie("jwt", cookieFlags(req));
  res.status(200).json({
    message: "User logged off successfully",
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await scrypt(password, salt, 64);
  return `${salt}:${derivedKey.toString("hex")}`;
}

async function comparePassword(inputPassword, storedHash) {
  const [salt, key] = storedHash.split(":");
  const keyBuffer = Buffer.from(key, "hex");
  const derivedKey = await scrypt(inputPassword, salt, 64);
  return crypto.timingSafeEqual(keyBuffer, derivedKey);
}

module.exports = {
  register,
  logon,
  logoff,
  hashPassword,
  comparePassword,
  userSchema,
};
