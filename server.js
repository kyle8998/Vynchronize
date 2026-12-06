const { loadEnvFile } = require('node:process');
const { createServer } = require('node:http');
const express = require('express');
const { Server } = require('socket.io');

try {
    loadEnvFile();
} catch (error) {
    if (error.code !== 'ENOENT') {
        throw error;
    }
}

const app = express();
const server = createServer(app);
const io = new Server(server);
const roomStates = new Map();
const youtubeApiKey = process.env.YT3_API_KEY;
const defaultVideos = {
    yt: 'M7lc1UVf-VE',
    dm: 'x26m1j4',
    vimeo: '76979871',
    html5: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
};

// Set given room for url parameter
let given_room = '';

app.use(express.static(__dirname));

app.get('/:room', function(req, res) {
    given_room = req.params.room;
    res.sendFile(__dirname + '/index.html');
});

server.listen(process.env.PORT || 3000, function() {
    console.log('Server listening on port %s', server.address().port);
});

io.on('connection', function(socket) {
    console.log('Connected: %s sockets connected', io.sockets.sockets.size);

    socket.emit('set id', { id: given_room });

    socket.on('reset url', function() {
        given_room = '';
    });

    socket.on('disconnect', function() {
        leaveRoom();
        console.log('%s disconnected: %s sockets connected', socket.id, io.sockets.sockets.size);
    });

    socket.on('new room', function(data) {
        const roomnum = String(data ?? '') || '1';
        if (socket.roomnum === roomnum) {
            return;
        }

        leaveRoom();
        socket.roomnum = roomnum;
        const roomKey = 'room-' + roomnum;
        socket.join(roomKey);

        let room = roomStates.get(roomKey);
        const isNewRoom = !room;
        if (isNewRoom) {
            room = {
                host: socket.id,
                hostName: socket.username,
                users: [],
                currPlayer: 0,
                currVideo: { ...defaultVideos },
                prevVideo: {
                    yt: { id: defaultVideos.yt, time: 0 },
                    dm: { id: defaultVideos.dm, time: 0 },
                    vimeo: { id: defaultVideos.vimeo, time: 0 },
                    html5: { id: defaultVideos.html5, time: 0 },
                },
                queue: { yt: [], dm: [], vimeo: [], html5: [] },
            };
            roomStates.set(roomKey, room);
            socket.send(socket.id);
            socket.emit('setHost');
        }
        room.users.push(socket.username);

        io.to(roomKey).emit('changeHostLabel', { username: room.hostName });
        updateQueueVideos();

        let currentVideo;
        switch (room.currPlayer) {
            case 0:
                currentVideo = room.currVideo.yt;
                break;
            case 1:
                currentVideo = room.currVideo.dm;
                io.to(roomKey).emit('createDaily', {});
                break;
            case 2:
                currentVideo = room.currVideo.vimeo;
                io.to(roomKey).emit('createVimeo', {});
                break;
            case 3:
                currentVideo = room.currVideo.html5;
                io.to(roomKey).emit('createHTML5', {});
                break;
            default:
                console.log('Error invalid player id');
        }
        socket.emit('changeVideoClient', { videoId: currentVideo });

        if (!isNewRoom) {
            // Give the guest's player a moment to load before asking the host to sync.
            setTimeout(function() {
                if (socket.rooms.has(roomKey) && roomStates.get(roomKey) === room) {
                    socket.to(room.host).emit('getData');
                }
            }, 1000);
        }
        updateRoomUsers(roomnum, room);
    });

    // ------------------------------------------------------------------------
    // ------------------------- Socket Functions -----------------------------
    // ------------------------------------------------------------------------

    // Play video
    socket.on('play video', function(data) {
        var roomnum = data.room
        io.sockets.in("room-" + roomnum).emit('playVideoClient');
    });

    // Event Listener Functions
    // Broadcast so host doesn't continuously call it on itself!
    socket.on('play other', function(data) {
        var roomnum = data.room
        socket.broadcast.to("room-" + roomnum).emit('justPlay');
    });

    socket.on('pause other', function(data) {
        var roomnum = data.room
        socket.broadcast.to("room-" + roomnum).emit('justPause');
    });

    socket.on('seek other', function(data) {
        var roomnum = data.room
        var currTime = data.time
        socket.broadcast.to("room-" + roomnum).emit('justSeek', {
            time: currTime
        });

        // Sync up
        // console.log("let me sync "+host)
        // socket.broadcast.to(host).emit('getData');
    });

    socket.on('play next', function(data, callback) {
        var videoId = "QUEUE IS EMPTY"
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            switch (room.currPlayer) {
                case 0:
                    if (room.queue.yt.length > 0) {
                        // Gets the video id from the room object
                        videoId = room.queue.yt.shift().videoId
                    }
                    break;
                case 1:
                    if (room.queue.dm.length > 0) {
                        videoId = room.queue.dm.shift().videoId
                    }
                    break;
                case 2:
                    if (room.queue.dm.length > 0) {
                        videoId = room.queue.vimeo.shift().videoId
                    }
                    break;
                case 3:
                    if (room.queue.html5.length > 0) {
                        videoId = room.queue.html5.shift().videoId
                    }
                    break;
                default:
                    console.log("Error invalid player id")
            }
            // console.log(videoId)
            // Remove video from the front end
            updateQueueVideos()
            callback({
                videoId: videoId
            })
        }
    });

    // Sync video
    socket.on('sync video', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            const roomnum = socket.roomnum;
            var currTime = data.time
            var state = data.state
            var videoId = data.videoId
            var playerId = room.currPlayer
            io.sockets.in("room-" + roomnum).emit('syncVideoClient', {
                time: currTime,
                state: state,
                videoId: videoId,
                playerId: playerId
            })
        }
    });

    // Enqueue video
    // Gets title then calls back
    socket.on('enqueue video', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            var user = data.user
            var videoId = data.videoId
            var title = ""
            switch (room.currPlayer) {
                case 0:
                    // See yt.js file
                    socket.emit('get title', {
                        videoId: videoId,
                        user: user,
                        api_key: youtubeApiKey
                    }, function(data) {
                        if (roomStates.get('room-' + socket.roomnum) !== room) {
                            return;
                        }
                        videoId = data.videoId
                        title = data.title
                        room.queue.yt.push({
                            videoId: videoId,
                            title: title
                        })
                        console.log(room.queue.yt)
                        // Update front end
                        updateQueueVideos()
                    })
                    break;
                case 1:
                    room.queue.dm.push({
                        videoId: videoId,
                        title: title
                    })
                    break;
                case 2:
                    room.queue.vimeo.push({
                        videoId: videoId,
                        title: title
                    })
                    break;
                case 3:
                    room.queue.html5.push({
                        videoId: videoId,
                        title: title
                    })
                    break;
                default:
                    console.log("Error invalid player id")
            }
        }
    })

    // Enqueue playlist
    // Gets all of the playlist videos and enqueues them
    // Only supported for YouTube
    socket.on('enqueue playlist', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            var user = data.user
            var playlistId = data.playlistId
            switch (room.currPlayer) {
                case 0:
                    // See yt.js file
                    socket.emit('get playlist videos', {
                        playlistId: playlistId,
                        user: user,
                        api_key: youtubeApiKey
                    })
                    break;
                case 1:
                    break;
                case 2:
                    break;
                case 3:
                    break;
                default:
                    console.log("Error invalid player id")
            }
        }
    })

    // Empty the queue
    socket.on('empty queue', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            switch (room.currPlayer) {
                case 0:
                    room.queue.yt = []
                    break;
                case 1:
                    room.queue.dm = []
                    break;
                case 2:
                    room.queue.vimeo = []
                    break;
                case 3:
                    room.queue.html5 = []
                    break;
                default:
                    console.log("Error invalid player id")
            }
            updateQueueVideos()
        }
    })

    // Remove a specific video from queue
    socket.on('remove at', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            var idx = data.idx
            switch (room.currPlayer) {
                case 0:
                    room.queue.yt.splice(idx, 1)
                    break;
                case 1:
                    room.queue.dm.splice(idx, 1)
                    break;
                case 2:
                    room.queue.vimeo.splice(idx, 1)
                    break;
                case 3:
                    room.queue.html5.splice(idx, 1)
                    break;
                default:
                    console.log("Error invalid player id")
            }
            updateQueueVideos()
        }
    })

    // Play a specific video from queue
    socket.on('play at', function(data, callback) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            var idx = data.idx
            var videoId = ""
            switch (room.currPlayer) {
                case 0:
                    videoId = room.queue.yt[idx].videoId
                    room.queue.yt.splice(idx, 1)
                    break;
                case 1:
                    room.queue.dm.splice(idx, 1)
                    break;
                case 2:
                    room.queue.vimeo.splice(idx, 1)
                    break;
                case 3:
                    room.queue.html5.splice(idx, 1)
                    break;
                default:
                    console.log("Error invalid player id")
            }
            updateQueueVideos()
            callback({
                videoId: videoId
            })
        }
    })

    // Change video
    socket.on('change video', function(data, callback) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            const roomnum = socket.roomnum;
            var videoId = data.videoId
            var time = data.time

            // This changes the room variable to the video id
            switch (room.currPlayer) {
                case 0:
                    // Set prev video before changing
                    room.prevVideo.yt.id = room.currVideo.yt
                    room.prevVideo.yt.time = time
                    // Set new video id
                    room.currVideo.yt = videoId
                    break;
                case 1:
                    // Set prev video before changing
                    room.prevVideo.dm.id = room.currVideo.dm
                    room.prevVideo.dm.time = time
                    // Set new video id
                    room.currVideo.dm = videoId
                    break;
                case 2:
                    // Set prev video before changing
                    room.prevVideo.vimeo.id = room.currVideo.vimeo
                    room.prevVideo.vimeo.time = time
                    // Set new video id
                    room.currVideo.vimeo = videoId
                    break;
                case 3:
                    // Set prev video before changing
                    room.prevVideo.html5.id = room.currVideo.html5
                    room.prevVideo.html5.time = time
                    // Set new video id
                    room.currVideo.html5 = videoId
                    break;
                default:
                    console.log("Error invalid player id")
            }

            io.sockets.in("room-" + roomnum).emit('changeVideoClient', {
                videoId: videoId
            });

            // If called from previous video, do a callback to seek to the right time
            if (data.prev) {
                // Call back to return the video id
                callback()
            }

        }

        // Auto sync with host after 1000ms of changing video
        // NOT NEEDED ANYMORE, IN THE CHANGEVIDEOCLIENT FUNCTION
        // setTimeout(function() {
        //     socket.broadcast.to(host).emit('getData');
        // }, 1000);

    });

    // Change to previous video
    socket.on('change previous video', function(data, callback) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            // This sets the videoId to the proper previous video
            switch (room.currPlayer) {
                case 0:
                    var videoId = room.prevVideo.yt.id
                    var time = room.prevVideo.yt.time
                    break;
                case 1:
                    var videoId = room.prevVideo.dm.id
                    var time = room.prevVideo.dm.time
                    break;
                case 2:
                    var videoId = room.prevVideo.vimeo.id
                    var time = room.prevVideo.vimeo.time
                    break;
                case 3:
                    var videoId = room.prevVideo.html5.id
                    var time = room.prevVideo.html5.time
                    break;
                default:
                    console.log("Error invalid player id")
            }

            console.log("Hot Swapping to Previous Video: " + videoId + " at current time: " + time)
            // Callback to go back to client to request the video change
            callback({
                videoId: videoId,
                time: time
            })
        }
    })

    // Get video id based on player
    socket.on('get video', function(callback) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            // Gets current video from room variable
            switch (room.currPlayer) {
                case 0:
                    var currVideo = room.currVideo.yt
                    break;
                case 1:
                    var currVideo = room.currVideo.dm
                    break;
                case 2:
                    var currVideo = room.currVideo.vimeo
                    break;
                case 3:
                    var currVideo = room.currVideo.html5
                    break;
                default:
                    console.log("Error invalid player id")
            }
            // Call back to return the video id
            callback(currVideo)
        }
    })

    // Change video player
    socket.on('change player', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            const roomnum = socket.roomnum;
            var playerId = data.playerId

            io.sockets.in("room-" + roomnum).emit('pauseVideoClient');
            // console.log(playerId)
            switch (playerId) {
                case 0:
                    io.sockets.in("room-" + roomnum).emit('createYoutube', {});
                    break;
                case 1:
                    io.sockets.in("room-" + roomnum).emit('createDaily', {});
                    break;
                case 2:
                    io.sockets.in("room-" + roomnum).emit('createVimeo', {});
                    break;
                case 3:
                    io.sockets.in("room-" + roomnum).emit('createHTML5', {});
                    break;
                default:
                    console.log("Error invalid player id")
            }

            // This changes the room variable to the player id
            room.currPlayer = playerId

            // This syncs the host whenever the player changes
            const host = room.host;
            socket.broadcast.to(host).emit('getData')
        }

    })

    // Change video player
    socket.on('change single player', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            var playerId = data.playerId

            switch (playerId) {
                case 0:
                    socket.emit('createYoutube', {});
                    break;
                case 1:
                    socket.emit('createDaily', {});
                    break;
                case 2:
                    socket.emit('createVimeo', {});
                    break;
                case 3:
                    socket.emit('createHTML5', {});
                    break;
                default:
                    console.log("Error invalid player id")
            }
            // After changing the player, resync with the host
            const host = room.host;
            socket.broadcast.to(host).emit('getData')
        }
    })


    // Send Message in chat
    socket.on('send message', function(data) {
        var encodedMsg = data.replace(/</g, "&lt;").replace(/>/g, "&gt;");
        // console.log(data);
        io.sockets.in("room-" + socket.roomnum).emit('new message', {
            msg: encodedMsg,
            user: socket.username
        });
    });

    // New User
    socket.on('new user', function(data, callback) {
        callback(true);
        // Data is username
        var encodedUser = data.replace(/</g, "&lt;").replace(/>/g, "&gt;");
        socket.username = encodedUser;
        //console.log(socket.username)
    });

    // Changes time for a specific socket
    socket.on('change time', function(data) {
        // console.log(data);
        var caller = data.id
        var time = data.time
        socket.broadcast.to(caller).emit('changeTime', {
            time: time
        });
    });

    // This just calls the syncHost function
    socket.on('sync host', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            //socket.broadcast.to(host).emit('syncVideoClient', { time: time, state: state, videoId: videoId });
            var host = room.host
            // If not host, recall it on host
            if (socket.id != host) {
                socket.broadcast.to(host).emit('getData')
            } else {
                socket.emit('syncHost')
            }
        }
    })

    // Emits the player status
    socket.on('player status', function(data) {
        // console.log(data);
        console.log(data)
    });

    // Change host
    socket.on('change host', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            console.log(room)
            const roomnum = socket.roomnum;
            var newHost = socket.id
            var currHost = room.host

            // If socket is already the host!
            if (newHost != currHost) {
                console.log("I want to be the host and my socket id is: " + newHost);

                // Broadcast to current host and set false
                socket.broadcast.to(currHost).emit('unSetHost')
                // Reset host
                room.host = newHost
                // Broadcast to new host and set true
                socket.emit('setHost')

                room.hostName = socket.username
                // Update host label in all sockets
                io.sockets.in("room-" + roomnum).emit('changeHostLabel', {
                    username: socket.username
                })
                // Notify alert
                socket.emit('notify alerts', {
                    alert: 1,
                    user: socket.username
                })
            }
        }
    })

    // Get host data
    socket.on('get host data', function(data) {
        const room = roomStates.get('room-' + socket.roomnum);
        if (room) {
            const roomnum = socket.roomnum;
            var host = room.host

            // Broadcast to current host and set false
            // Call back not supported when broadcasting

            // Checks if it has the data, if not get the data and recursively call again
            if (data.currTime === undefined) {
                // Saves the original caller so the host can send back the data
                var caller = socket.id
                socket.broadcast.to(host).emit('getPlayerData', {
                    room: roomnum,
                    caller: caller
                })
            } else {
                var caller = data.caller
                // Call necessary function on the original caller
                socket.broadcast.to(caller).emit('compareHost', data);
            }
        }

    })

    // Calls notify functions
    socket.on('notify alerts', function(data) {
        var alert = data.alert
        console.log("entered notify alerts")
        var encodedUser = ""
        if (data.user) {
            encodedUser = data.user.replace(/</g, "&lt;").replace(/>/g, "&gt;")
        }

        switch (alert) {
            // Enqueue alert
            case 0:
                var encodedTitle = ""
                if (data.title) {
                    encodedTitle = data.title.replace(/</g, "&lt;").replace(/>/g, "&gt;")
                }
                io.sockets.in("room-" + socket.roomnum).emit('enqueueNotify', {
                    user: encodedUser,
                    title: encodedTitle
                })
                break;
                // Host Change Alert
            case 1:
                io.sockets.in("room-" + socket.roomnum).emit('changeHostNotify', {
                    user: encodedUser
                })
                break;
                // Empty Queue Alert
            case 2:
                io.sockets.in("room-" + socket.roomnum).emit('emptyQueueNotify', {
                    user: encodedUser
                })
                break;
                // Beta Message Alert
            case 3:
                console.log("yoyoyoyoyo")
                io.sockets.in("room-" + socket.roomnum).emit('betaNotify', {})
                break;
            default:
                console.log("Error alert id")
        }
    })

    function leaveRoom() {
        const roomnum = socket.roomnum;
        const roomKey = 'room-' + roomnum;
        const room = roomStates.get(roomKey);
        if (!room) {
            return;
        }

        socket.leave(roomKey);
        const wasHost = room.host === socket.id;
        if (wasHost && socket.connected) {
            socket.emit('unSetHost');
        }

        const members = io.sockets.adapter.rooms.get(roomKey);
        if (!members?.size) {
            roomStates.delete(roomKey);
            return;
        }

        if (wasHost) {
            const nextHost = members.values().next().value;
            io.to(nextHost).emit('autoHost', { roomnum });
        }

        const userIndex = room.users.indexOf(socket.username);
        if (userIndex !== -1) {
            room.users.splice(userIndex, 1);
            updateRoomUsers(roomnum, room);
        }
    }

    function updateRoomUsers(roomnum, room) {
        io.to('room-' + roomnum).emit('get users', room.users);
    }

    function updateQueueVideos() {
        const roomKey = 'room-' + socket.roomnum;
        const room = roomStates.get(roomKey);
        if (room) {
            io.to(roomKey).emit('get vidlist', {
                vidlist: room.queue,
                currPlayer: room.currPlayer,
            });
        }
    }
});
