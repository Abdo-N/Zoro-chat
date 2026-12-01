// groupsRepo.js: database queries for groups and group membership
import { db } from './index.js';

const insertGroupStatement = db.prepare(`
  INSERT INTO groups (name, created_by)
  VALUES (?, ?) 
`);//creating new group

const insertMemberStatement = db.prepare(`
  INSERT OR IGNORE INTO group_members (group_id, user_id)
  VALUES (?, ?)
`);//inserting group members

const createGroupTransaction = db.transaction((name, creatorId, userIds) => {
  const result = insertGroupStatement.run(name, creatorId); //creating a group then returning info of that group as groupID
  const groupId = Number(result.lastInsertRowid);//returning groupID in Number form

  const everyone = new Set([creatorId, ...userIds]);//creating set of members with the creator the first in it 
  for (const userId of everyone) {
    insertMemberStatement.run(groupId, userId); //inserting every member
  }

  return groupId;
});


const findGroupStatement = db.prepare(`
  SELECT *
  FROM groups
  WHERE id = ?
`);//returning a group from the db schema

const memberRowsStatement = db.prepare(`
  SELECT u.id, u.username
  FROM group_members AS gm
  JOIN users AS u ON u.id = gm.user_id
  WHERE gm.group_id = ?
  ORDER BY u.username COLLATE NOCASE, u.id
`);//listing members of a group (sorted alphabetically ignoring the Caps)

export function findById(groupId) {
  const group = findGroupStatement.get(groupId);//returning one from findGroupStatement
  if (!group) return null;
  return { ...group, members: memberRowsStatement.all(groupId) };
}// returning a group

export function memberIds(groupId) {
  return memberRowsStatement.all(groupId).map(member => member.id);
}//returning members of a group

export function createGroup(name, creatorId, userIds) {
  const groupId = createGroupTransaction(name, creatorId, userIds);
  return findById(groupId);
}//creating a group then returing its info

const isMemberStatement = db.prepare(`
  SELECT 1
  FROM group_members
  WHERE group_id = ? AND user_id = ?
`);//returns atleast a row if a member

const groupIdsForUserStatement = db.prepare(`
  SELECT g.id
  FROM groups AS g
  JOIN group_members AS gm ON gm.group_id = g.id
  WHERE gm.user_id = ?
  ORDER BY g.id
`);//return groupIDs a user in from the db


export function isMember(groupId, userId) {
  return isMemberStatement.get(groupId, userId) !== undefined;
}//checks if member

export function addMember(groupId, userId) {
  insertMemberStatement.run(groupId, userId);
  return findById(groupId);
}//adding a member then returning a group info

export function listForUser(userId) {
  return groupIdsForUserStatement.all(userId).map(row => findById(row.id));
}//return groupIDs a user