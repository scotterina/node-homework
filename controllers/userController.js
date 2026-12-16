const { userSchema } = require("../validation/userSchema");
const prisma = require("../db/prisma");
const crypto = require("crypto");
const utils = require("util");
const scrypt = utils.promisify(crypto.scrypt);

const { randomUUID } = require("crypto");
const jwt = require("jsonwebtoken");
const { StatusCodes } = require("http-status-codes");
const { OAuth2Client } = require("google-auth-library");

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

async function googleLogon(req, res, next) {
  const code = req.body?.code;

  if (typeof code !== "string" || !code.trim()) {
    return res.status(400).json({
      message: "Google authorization code is required",
    });
  }

  if (req.get("Origin") !== process.env.GOOGLE_REDIRECT_URI) {
    return res.status(403).json({
      message: "Invalid request origin",
    });
  }

  try {
    const client = new OAuth2Client(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI,
    );

    let ticket;

    // exchange authorization code and verify identity
    try {
      const { tokens } = await client.getToken(code);

      if (!tokens.id_token) {
        return res.status(401).json({
          message: "Google identity token is missing",
        });
      }

      ticket = await client.verifyIdToken({
        idToken: tokens.id_token,
        audience: process.env.GOOGLE_CLIENT_ID,
      });
    } catch (err) {
      console.log("Google OAuth error:", err.response?.data?.error);
      console.log(
        "Google OAuth description:",
        err.response?.data?.error_description,
      );
      console.log(
        "Google client ID configured:",
        !!process.env.GOOGLE_CLIENT_ID,
      );
      console.log(
        "Google client secret configured:",
        !!process.env.GOOGLE_CLIENT_SECRET,
      );
      console.log("Google redirect URI:", process.env.GOOGLE_REDIRECT_URI);
      return res.status(401).json({
        message: "Google authentication failed",
      });
    }

    const payload = ticket.getPayload();

    if (!payload?.email || !payload.email_verified || !payload.sub) {
      return res.status(401).json({
        message: "Google identity could not be verified",
      });
    }

    const email = payload.email.toLowerCase();
    const name = (payload.name || email.split("@")[0]).slice(0, 30);
    const googleId = payload.sub;

    // check for an existing Google user
    let user = await prisma.user.findUnique({
      where: { googleId },
    });

    if (user) {
      const csrfToken = setJwtCookie(req, res, user);

      return res.status(200).json({
        name: user.name,
        email: user.email,
        csrfToken,
      });
    }

    // check for an existing password-based account
    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      return res.status(409).json({
        message:
          "An account with this email already exists. Please use your original login method.",
      });
    }

    // generate a random password for the Google user
    const hashedPassword = await hashPassword(
      crypto.randomBytes(32).toString("hex"),
    );

    // create a new user
    user = await prisma.user.create({
      data: {
        name,
        email,
        hashedPassword,
        googleId,
      },
      select: {
        id: true,
        name: true,
        email: true,
      },
    });

    const csrfToken = setJwtCookie(req, res, user);

    return res.status(201).json({
      user,
      csrfToken,
    });
  } catch (err) {
    if (err.code === "P2002") {
      return res.status(409).json({
        message: "User already exists. Please try logging in again.",
      });
    }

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
  googleLogon,
  logoff,
  hashPassword,
  comparePassword,
  userSchema,
};
