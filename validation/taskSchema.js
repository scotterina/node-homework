const Joi = require("joi");

const taskSchema = Joi.object({
  title: Joi.string().trim().min(3).max(30).required(),
  isCompleted: Joi.boolean().default(false).not(null),
  priority: Joi.string().valid("low", "medium", "high").default("medium"),
});

const patchTaskSchema = Joi.object({
  title: Joi.string().trim().min(3).max(30).not(null),
  isCompleted: Joi.boolean().not(null),
  priority: Joi.string().valid("low", "medium", "high").not(null),
})
  .min(1)
  .message("No attributes to change were specified.");

const taskLogSchema = Joi.object({
  status: Joi.string().trim().min(1).max(255).required(),
  progress: Joi.number().integer().min(0).max(100).required(),
});

module.exports = { taskSchema, patchTaskSchema, taskLogSchema };
