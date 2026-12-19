import { userModel } from "../models/index.js";

const userController = {
    getAllUsers: async (req, res) => {
        try {
            const users = await userModel.findAll();
            if(users.length == 0) {
                return res.status(404).json({
                    error: "No users found",
                });
            }
            return res.status(200).json(users);
        } catch (error) {
            return res.status(500).json({
                error: error
            })
        }
    }
}

export default userController;