import mongoose, { Schema, Document, Types } from 'mongoose';

/**
 * C1: one brief a user asked for -- the question, the sources, and the
 * rendered brief. Private to the user; never shared or published.
 */
export type LibraryBriefStatus = 'running' | 'ready' | 'failed';

export interface ILibraryBrief extends Document {
  userId: Types.ObjectId;
  question: string;
  language: string;
  documentIds: Types.ObjectId[];
  status: LibraryBriefStatus;
  markdown?: string;
  html?: string;
  wordCount?: number;
  sourcesUsed?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
  tenantId?: string;
}

const libraryBriefSchema: Schema<ILibraryBrief> = new Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    question: { type: String, required: true },
    language: { type: String, required: true, default: 'en' },
    documentIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'LibraryDocument' }],
    status: {
      type: String,
      required: true,
      enum: ['running', 'ready', 'failed'],
      default: 'running',
      index: true,
    },
    markdown: { type: String },
    html: { type: String },
    wordCount: { type: Number, min: 0 },
    sourcesUsed: { type: Number, min: 0 },
    costUsd: { type: Number, min: 0 },
    inputTokens: { type: Number, min: 0 },
    outputTokens: { type: Number, min: 0 },
    error: { type: String },
    tenantId: { type: String, index: true },
  },
  { timestamps: true },
);

libraryBriefSchema.index({ userId: 1, createdAt: -1 });

export default libraryBriefSchema;
