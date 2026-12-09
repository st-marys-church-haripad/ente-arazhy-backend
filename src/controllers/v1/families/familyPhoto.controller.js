const mongoose = require('mongoose');
const Family = require('../../../models/family.model');
const { parseImageUpload, detectImageType } = require('../../../lib/imageUpload');
const { uploadFamilyPhoto, deleteStoredFile } = require('../../../lib/storage');

const isAdminOrVicar = (user) => user?.role === 'ADMIN' || user?.role === 'VICAR';

/* Admin/vicar: any family. Family head: only their own family. */
const canManagePhoto = (user, familyId) =>
  isAdminOrVicar(user) ||
  (user?.role === 'FAMILY_HEAD' && user.familyId && String(user.familyId) === String(familyId));

/**
 * Upload or replace the family photo
 * PUT /:id/photo
 * Body: multipart/form-data with the file in the field "photo" (JPEG, PNG or WebP, max 5MB)
 */
exports.uploadPhoto = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ success: false, message: 'Family not found' });
    }

    if (!canManagePhoto(req.user, id)) {
      return res.status(403).json({
        success: false,
        message: 'You are not allowed to change this family photo'
      });
    }

    const family = await Family.findById(id).select('photoPath').lean();
    if (!family) {
      return res.status(404).json({ success: false, message: 'Family not found' });
    }

    let buffer;
    try {
      buffer = await parseImageUpload(req);
    } catch (error) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }

    const image = detectImageType(buffer);
    if (!image) {
      return res.status(400).json({
        success: false,
        message: 'Only JPEG, PNG or WebP photos are allowed'
      });
    }

    const newPath = await uploadFamilyPhoto(id, buffer, image);

    let updated;
    try {
      updated = await Family.findByIdAndUpdate(
        id,
        { $set: { photoPath: newPath, photoUpdatedAt: new Date() } },
        { new: true }
      )
        .select('photoUpdatedAt')
        .lean();
    } catch (error) {
      await deleteStoredFile(newPath); // do not leave an unused file behind
      throw error;
    }

    await deleteStoredFile(family.photoPath); // remove the previous photo

    res.status(200).json({
      success: true,
      message: 'Family photo updated',
      data: { familyId: id, photoUpdatedAt: updated?.photoUpdatedAt }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Remove the family photo
 * DELETE /:id/photo
 */
exports.deletePhoto = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ success: false, message: 'Family not found' });
    }

    if (!canManagePhoto(req.user, id)) {
      return res.status(403).json({
        success: false,
        message: 'You are not allowed to change this family photo'
      });
    }

    const family = await Family.findByIdAndUpdate(
      id,
      { $unset: { photoPath: 1, photoUpdatedAt: 1 } },
      { new: false }
    )
      .select('photoPath')
      .lean();

    if (!family) {
      return res.status(404).json({ success: false, message: 'Family not found' });
    }

    await deleteStoredFile(family.photoPath);

    res.status(200).json({ success: true, message: 'Family photo removed' });
  } catch (error) {
    next(error);
  }
};