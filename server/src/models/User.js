import { DataTypes, Model } from 'sequelize';

export const Roles = Object.freeze({ USER: 'USER', ORGANIZER: 'ORGANIZER', ADMIN: 'ADMIN' });

export class User extends Model {
  /** Safe public representation (never exposes passwordHash). */
  toJSON() {
    const { passwordHash, ...rest } = this.get({ plain: true });
    void passwordHash;
    return rest;
  }
}

export function initUser(sequelize) {
  User.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      email: {
        type: DataTypes.STRING(254),
        allowNull: false,
        unique: true,
        validate: { isEmail: true },
        set(value) {
          this.setDataValue('email', String(value).trim().toLowerCase());
        },
      },
      name: { type: DataTypes.STRING(100), allowNull: false, validate: { len: [1, 100] } },
      passwordHash: { type: DataTypes.STRING, allowNull: false },
      role: {
        type: DataTypes.ENUM(...Object.values(Roles)),
        allowNull: false,
        defaultValue: Roles.USER,
      },
    },
    { sequelize, modelName: 'User', tableName: 'users', underscored: true },
  );
  return User;
}
