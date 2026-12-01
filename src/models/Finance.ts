import mongoose, { Document, Schema, Types } from 'mongoose';

export interface IExpenseCategory extends Document {
  tenantId: Types.ObjectId;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const expenseCategorySchema = new Schema<IExpenseCategory>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

expenseCategorySchema.index({ tenantId: 1, name: 1 }, { unique: true });

export const ExpenseCategory = mongoose.model<IExpenseCategory>(
  'ExpenseCategory',
  expenseCategorySchema
);

export interface IExpense extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  categoryId: Types.ObjectId;
  categoryName: string;
  title: string;
  amount: number;
  paymentMethod: 'CASH' | 'BANK' | 'BKASH' | 'NAGAD' | 'CARD';
  reference?: string;
  expenseDate: Date;
  notes?: string;
  recordedBy: Types.ObjectId;
  cashRegisterSessionId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const expenseSchema = new Schema<IExpense>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    categoryId: { type: Schema.Types.ObjectId, ref: 'ExpenseCategory', required: true },
    categoryName: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0.01 },
    paymentMethod: {
      type: String,
      enum: ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD'],
      default: 'CASH',
    },
    reference: { type: String, default: '' },
    expenseDate: { type: Date, default: Date.now, index: true },
    notes: { type: String, default: '' },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    cashRegisterSessionId: { type: Schema.Types.ObjectId, ref: 'CashRegisterSession' },
  },
  { timestamps: true }
);

expenseSchema.index({ tenantId: 1, branchId: 1, expenseDate: -1 });

export const Expense = mongoose.model<IExpense>('Expense', expenseSchema);

export interface ICashMovementEntry {
  type: 'CASH_IN' | 'CASH_OUT';
  amount: number;
  reason: string;
  recordedBy: Types.ObjectId;
  createdAt: Date;
}

export interface ICashRegisterSession extends Document {
  tenantId: Types.ObjectId;
  branchId: Types.ObjectId;
  openedBy: Types.ObjectId;
  openedByName: string;
  closedBy?: Types.ObjectId;
  closedByName?: string;
  openedAt: Date;
  closedAt?: Date;
  openingBalance: number;
  cashSales: number;
  cashRefunds: number;
  cashExpenses: number;
  cashDueCollections: number;
  cashInTotal: number;
  cashOutTotal: number;
  expectedClosingBalance: number;
  actualClosingBalance?: number;
  variance?: number;
  movements: ICashMovementEntry[];
  closingNotes?: string;
  status: 'OPEN' | 'CLOSED';
  createdAt: Date;
  updatedAt: Date;
}

const cashRegisterSessionSchema = new Schema<ICashRegisterSession>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    openedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    openedByName: { type: String, required: true },
    closedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    closedByName: { type: String },
    openedAt: { type: Date, default: Date.now },
    closedAt: { type: Date },
    openingBalance: { type: Number, required: true, min: 0 },
    cashSales: { type: Number, default: 0 },
    cashRefunds: { type: Number, default: 0 },
    cashExpenses: { type: Number, default: 0 },
    cashDueCollections: { type: Number, default: 0 },
    cashInTotal: { type: Number, default: 0 },
    cashOutTotal: { type: Number, default: 0 },
    expectedClosingBalance: { type: Number, default: 0 },
    actualClosingBalance: { type: Number },
    variance: { type: Number },
    movements: [
      {
        type: { type: String, enum: ['CASH_IN', 'CASH_OUT'], required: true },
        amount: { type: Number, required: true, min: 0.01 },
        reason: { type: String, required: true },
        recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    closingNotes: { type: String, default: '' },
    status: { type: String, enum: ['OPEN', 'CLOSED'], default: 'OPEN', index: true },
  },
  { timestamps: true }
);

cashRegisterSessionSchema.index({ tenantId: 1, branchId: 1, status: 1 });
cashRegisterSessionSchema.index({ tenantId: 1, openedAt: -1 });

export const CashRegisterSession = mongoose.model<ICashRegisterSession>(
  'CashRegisterSession',
  cashRegisterSessionSchema
);
